import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express, { NextFunction, Request, Response } from 'express';
import { HostType, UserRole } from '@prisma/client';
import { prisma } from '../core/prisma.client.js';
import { HostsService } from '../services/hosts.service.js';
import { VaultService } from '../services/vault.service.js';
import { computeSafeKeyFingerprint, sanitizeKeyFingerprint } from '../core/credential-fingerprint.js';
import { NotificationConfig, NotificationService } from '../core/notification.service.js';
import {
  REDACTED_SECRET_MASK,
  redactDiscordWebhookUrl,
  redactGenericWebhookUrl,
  redactNextcloudRoomTokenOrWebhook,
  redactNotificationConfig
} from '../core/notification-redaction.js';
import { SettingsController } from '../controllers/settings.controller.js';
import { AuthenticatedRequest } from '../middlewares/auth.middleware.js';

interface PropertyRestore {
  restore: () => void;
}

function stubMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  impl: Function
): PropertyRestore {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, {
    value: impl,
    configurable: true,
    writable: true
  });
  return {
    restore: () => {
      if (original) {
        Object.defineProperty(target, key, original);
      }
    }
  };
}

function createNotificationTestApp(role: UserRole = UserRole.ADMIN): express.Express {
  const app = express();
  app.use(express.json());
  app.use((req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    req.user = {
      userId: '00000000-0000-0000-0000-000000000002',
      email: 'security-test@test.local',
      role,
      tokenVersion: 0
    };
    next();
  });
  app.get('/notifications', (req: Request, res: Response, next: NextFunction) =>
    SettingsController.getNotificationSettings(req, res, next)
  );
  app.put('/notifications', (req: Request, res: Response, next: NextFunction) =>
    SettingsController.updateNotificationSettings(req, res, next)
  );
  app.post('/notifications/test', (req: Request, res: Response, next: NextFunction) =>
    SettingsController.testNotificationChannel(req, res, next)
  );
  return app;
}

async function startTestServer(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral loopback server');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

function cloneConfig(cfg: NotificationConfig): NotificationConfig {
  return {
    ...cfg,
    homeAssistant: cfg.homeAssistant ? { ...cfg.homeAssistant } : undefined,
    nextcloudTalk: cfg.nextcloudTalk ? { ...cfg.nextcloudTalk } : undefined,
    discord: cfg.discord ? { ...cfg.discord } : undefined,
    telegram: cfg.telegram ? { ...cfg.telegram } : undefined,
    genericWebhook: cfg.genericWebhook
      ? {
          ...cfg.genericWebhook,
          customHeaders: cfg.genericWebhook.customHeaders ? { ...cfg.genericWebhook.customHeaders } : undefined
        }
      : undefined
  };
}

function buildFullSecretConfig(): NotificationConfig {
  return {
    enabled: true,
    publicUrl: 'https://fleet.example.lan',
    webhookSecret: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_WHSEC',
    homeAssistant: {
      enabled: true,
      url: 'https://ha.example.lan:8123',
      token: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_HA',
      notifyService: 'notify.mobile_app_pixel',
      enableActions: true,
      publicUrl: 'https://fleet.example.lan',
      syncEntitiesEnabled: true,
      allowHaTrigger: false,
      pollIntervalSeconds: 10
    },
    nextcloudTalk: {
      enabled: true,
      url: 'https://cloud.example.lan',
      roomTokenOrWebhook: 'https://cloud.example.lan/ocs/v2.php/apps/spreed/api/v1/chat/MOCK_NC_ROOM_SECRET',
      botSecret: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_NC_BOT'
    },
    discord: {
      enabled: true,
      webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_DISC'
    },
    telegram: {
      enabled: true,
      botToken: '123456789:MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TG',
      chatId: '-100999888777'
    },
    genericWebhook: {
      enabled: true,
      webhookUrl: 'https://hookuser:MOCK_URL_PASS_SECRET@n8n.example.lan/webhook/events?token=MOCK_QUERY_TOKEN&env=prod',
      customHeaders: {
        Authorization: 'Bearer MOCK_HEADER_BEARER',
        'X-API-Key': 'MOCK_HEADER_APIKEY',
        'X-Custom-Token': 'MOCK_CUSTOM_SECRET'
      }
    }
  };
}

test('SEC-001 — Non-reversible credentials.keyFingerprint write & read sanitization', async (t) => {
  await t.test('computeSafeKeyFingerprint hashs API secrets non-reversibly and preserves valid OpenSSH fingerprints', () => {
    const rawApiKey = '1-MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TRUENAS_KEY';
    const fp = computeSafeKeyFingerprint({ authType: 'API_KEY', apiKey: rawApiKey });
    assert.ok(fp);
    assert.match(fp, /^sha256:[0-9a-f]{16}$/);
    assert.equal(fp.includes(rawApiKey), false);

    const openSshSha = 'SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8';
    assert.equal(
      computeSafeKeyFingerprint({ authType: 'SSH_KEY', username: 'fleetupdate', hostFingerprint: openSshSha }),
      openSshSha
    );

    const openSshMd5 = 'MD5:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff';
    assert.equal(
      computeSafeKeyFingerprint({ authType: 'SSH_KEY', username: 'fleetupdate', keyFingerprint: openSshMd5 }),
      openSshMd5
    );

    // Invalid value passed inside hostFingerprint must not bypass hashing
    const forgedFp = computeSafeKeyFingerprint({
      authType: 'API_KEY',
      hostFingerprint: 'MOCK_FAKE_RAW_SECRET',
      apiKey: 'MOCK_REAL_KEY'
    });
    assert.ok(forgedFp);
    assert.match(forgedFp, /^sha256:[0-9a-f]{16}$/);
    assert.equal(forgedFp.includes('MOCK_FAKE_RAW_SECRET'), false);

    // Metadata-only object with no key fields returns null
    assert.equal(computeSafeKeyFingerprint({ authType: 'API_SECRET' }), null);
    assert.equal(computeSafeKeyFingerprint(null), null);
  });

  await t.test('HostsService.createHost et updateHost ne stockent jamais apiKey/tokenId en clair dans keyFingerprint', async () => {
    const capturedFingerprints: Array<{ source: string; keyFingerprint: unknown }> = [];
    const adapterCases: Array<{
      adapterType: HostType;
      credentials: Record<string, string>;
      forbiddenSecrets: string[];
    }> = [
      {
        adapterType: HostType.TRUENAS,
        credentials: { authType: 'API_KEY', apiKey: '1-MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TRUENAS' },
        forbiddenSecrets: ['1-MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TRUENAS']
      },
      {
        adapterType: HostType.OPNSENSE,
        credentials: { authType: 'BASIC_AUTH', apiKey: 'MOCK_OPN_API_KEY', apiSecret: 'MOCK_OPN_SECRET' },
        forbiddenSecrets: ['MOCK_OPN_API_KEY', 'MOCK_OPN_SECRET']
      },
      {
        adapterType: HostType.DOCKER,
        credentials: { authType: 'BEARER_TOKEN', apiKey: 'MOCK_DOCKER_BEARER_TOKEN' },
        forbiddenSecrets: ['MOCK_DOCKER_BEARER_TOKEN']
      },
      {
        adapterType: HostType.PROXMOX_BACKUP_SERVER,
        credentials: { authType: 'API_TOKEN', tokenId: 'root@pbs!tok=MOCK_PBS_INLINE_SECRET' },
        forbiddenSecrets: ['MOCK_PBS_INLINE_SECRET', 'root@pbs!tok']
      },
      {
        adapterType: HostType.HOME_ASSISTANT,
        credentials: { authType: 'BEARER_TOKEN', accessToken: 'MOCK_HA_LLAT_SECRET' },
        forbiddenSecrets: ['MOCK_HA_LLAT_SECRET']
      }
    ];

    const hostBase = {
      id: 'aaaa0000-0000-0000-0000-000000000001',
      name: 'test-host',
      description: null,
      adapterType: HostType.TRUENAS,
      endpointUrl: 'https://192.0.2.50',
      port: 443,
      isOnline: true,
      lastCheckAt: null,
      requiresReboot: false,
      availableUpdatesCount: 0,
      currentVersion: null,
      targetVersion: null,
      metadata: {},
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z')
    };

    const restores = [
      stubMethod(prisma.host, 'create', async (args: { data: { adapterType: HostType } }) => ({
        ...hostBase,
        adapterType: args.data.adapterType
      })),
      stubMethod(prisma.host, 'update', async () => hostBase),
      stubMethod(prisma.credential, 'create', async (args: { data: { keyFingerprint: unknown } }) => {
        capturedFingerprints.push({ source: 'create', keyFingerprint: args.data.keyFingerprint });
        return {
          id: 'cred-1',
          hostId: hostBase.id,
          encryptedPayload: 'mock',
          authType: 'API_SECRET',
          keyFingerprint: typeof args.data.keyFingerprint === 'string' ? args.data.keyFingerprint : null,
          createdAt: new Date(),
          updatedAt: new Date()
        };
      }),
      stubMethod(
        prisma.credential,
        'upsert',
        async (args: { create: { keyFingerprint: unknown }; update: { keyFingerprint: unknown } }) => {
          capturedFingerprints.push({ source: 'upsert.create', keyFingerprint: args.create.keyFingerprint });
          capturedFingerprints.push({ source: 'upsert.update', keyFingerprint: args.update.keyFingerprint });
          return {
            id: 'cred-1',
            hostId: hostBase.id,
            encryptedPayload: 'mock',
            authType: 'API_SECRET',
            keyFingerprint: typeof args.update.keyFingerprint === 'string' ? args.update.keyFingerprint : null,
            createdAt: new Date(),
            updatedAt: new Date()
          };
        }
      )
    ];

    try {
      for (const testCase of adapterCases) {
        capturedFingerprints.length = 0;
        await HostsService.createHost({
          name: `host-${testCase.adapterType}`,
          adapterType: testCase.adapterType,
          endpointUrl: 'https://192.0.2.50',
          credentials: testCase.credentials
        });
        assert.equal(capturedFingerprints.length, 1);
        const fp = String(capturedFingerprints[0].keyFingerprint);
        assert.match(fp, /^sha256:[0-9a-f]{16}$/);
        for (const forbidden of testCase.forbiddenSecrets) {
          assert.equal(fp.includes(forbidden), false, `keyFingerprint ne doit pas contenir ${forbidden}`);
        }
      }

      // Update & rotation must update sha256 fingerprint cleanly
      capturedFingerprints.length = 0;
      await HostsService.updateHost(hostBase.id, {
        credentials: { authType: 'API_KEY', apiKey: 'MOCK_KEY_V1' }
      });
      assert.equal(capturedFingerprints.length, 2);
      const v1 = String(capturedFingerprints[0].keyFingerprint);
      assert.match(v1, /^sha256:[0-9a-f]{16}$/);
      assert.equal(capturedFingerprints[1].keyFingerprint, v1);

      capturedFingerprints.length = 0;
      const rotated = await VaultService.rotateHostSecret({
        hostId: hostBase.id,
        credentials: { authType: 'API_KEY', apiKey: 'MOCK_KEY_V2' }
      });
      assert.equal(capturedFingerprints.length, 2);
      const v2 = String(capturedFingerprints[0].keyFingerprint);
      assert.match(v2, /^sha256:[0-9a-f]{16}$/);
      assert.notEqual(v2, v1);
      assert.equal(rotated.keyFingerprint, v2);
    } finally {
      restores.forEach((r) => r.restore());
    }
  });

  await t.test('HostsService et VaultService neutralisent les clés legacy en clair lors de la lecture', async () => {
    const legacyTrueNasKey = '1-MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_LEGACY_PLAIN';
    const legacyOpnsenseKey = 'opn_legacy_plaintext_api_key';
    const validHash = 'sha256:0123456789abcdef';
    const validSsh = 'SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8';
    const now = new Date('2026-01-01T00:00:00Z');

    const mockHosts = [
      {
        id: 'h-legacy-truenas',
        name: 'truenas-legacy',
        adapterType: HostType.TRUENAS,
        endpointUrl: 'https://192.0.2.10',
        credential: { id: 'c1', authType: 'API_SECRET', keyFingerprint: legacyTrueNasKey, updatedAt: now },
        updateTasks: []
      },
      {
        id: 'h-legacy-vault-label',
        name: 'opnsense-legacy',
        adapterType: HostType.OPNSENSE,
        endpointUrl: 'https://192.0.2.11',
        credential: { id: 'c2', authType: 'API_SECRET', keyFingerprint: 'Vault Secret', updatedAt: now },
        updateTasks: []
      },
      {
        id: 'h-valid-ssh',
        name: 'linux-ssh',
        adapterType: HostType.LINUX_SSH,
        endpointUrl: 'ssh://192.0.2.12',
        credential: { id: 'c3', authType: 'SSH_KEY', keyFingerprint: validSsh, updatedAt: now },
        updateTasks: []
      },
      {
        id: 'h-valid-hash',
        name: 'docker-new',
        adapterType: HostType.DOCKER,
        endpointUrl: 'https://192.0.2.13',
        credential: { id: 'c4', authType: 'BEARER_TOKEN', keyFingerprint: validHash, updatedAt: now },
        updateTasks: []
      }
    ];

    const restores = [
      stubMethod(prisma.host, 'findMany', async () => mockHosts),
      stubMethod(prisma.host, 'findUnique', async () => ({
        ...mockHosts[0],
        updateTasks: [],
        backupRecords: []
      })),
      stubMethod(prisma.credential, 'findMany', async () => [
        { id: 'c1', hostId: 'h1', authType: 'API_SECRET', keyFingerprint: legacyOpnsenseKey, createdAt: now, updatedAt: now },
        { id: 'c2', hostId: 'h2', authType: 'BEARER_TOKEN', keyFingerprint: validHash, createdAt: now, updatedAt: now }
      ])
    ];

    try {
      const listed = await HostsService.listHosts();
      assert.equal(listed[0].credential?.keyFingerprint, null);
      assert.equal(listed[1].credential?.keyFingerprint, null);
      assert.equal(listed[2].credential?.keyFingerprint, validSsh);
      assert.equal(listed[3].credential?.keyFingerprint, validHash);
      assert.equal(JSON.stringify(listed).includes(legacyTrueNasKey), false);

      const single = await HostsService.getHostById('h-legacy-truenas');
      assert.ok(single);
      assert.equal(single.credential?.keyFingerprint, null);
      assert.equal(JSON.stringify(single).includes(legacyTrueNasKey), false);

      const vaultEntries = await VaultService.listVaultEntries();
      assert.equal(vaultEntries[0].keyFingerprint, null);
      assert.equal(vaultEntries[1].keyFingerprint, validHash);
      assert.equal(JSON.stringify(vaultEntries).includes(legacyOpnsenseKey), false);
      assert.equal(sanitizeKeyFingerprint(''), null);
    } finally {
      restores.forEach((r) => r.restore());
    }
  });
});

test('SEC-003 — Centralized notification redaction, safe PUT merge, and test resolution', async (t) => {
  await t.test('URL and channel redaction helpers mask all secret channels cleanly', () => {
    assert.equal(
      redactDiscordWebhookUrl('https://discord.com/api/webhooks/123456789/MOCK_DISC_SECRET_TOKEN?thread_id=1'),
      'https://discord.com/api/webhooks/123456789/••••••••'
    );
    assert.equal(
      redactDiscordWebhookUrl('https://user:secretpass@proxy.lan/discord/hook_secret?k=1'),
      'https://proxy.lan/••••••••'
    );
    assert.equal(redactNextcloudRoomTokenOrWebhook('bare_room_token_secret'), REDACTED_SECRET_MASK);
    assert.equal(
      redactNextcloudRoomTokenOrWebhook('https://cloud.example.lan/ocs/v2.php/apps/spreed/api/v1/chat/secret_room'),
      'https://cloud.example.lan/ocs/v2.php/apps/spreed/api/v1/chat/••••••••'
    );
    assert.equal(
      redactGenericWebhookUrl('https://hooks.example.lan/webhook/fleetupdate'),
      'https://hooks.example.lan/webhook/fleetupdate'
    );
    assert.equal(
      redactGenericWebhookUrl('https://user:pass@hooks.example.lan/hook?api_key=RAW_KEY&mode=async'),
      'https://••••••••@hooks.example.lan/hook?api_key=••••••••&mode=async'
    );

    const cfg = buildFullSecretConfig();
    const redacted = redactNotificationConfig(cfg);
    assert.equal(redacted.webhookSecret, REDACTED_SECRET_MASK);
  });

  await t.test('GET et PUT /notifications ne fuitent aucun secret et préservent les secrets lors d un PUT partiel ou écho masqué', async () => {
    let store = buildFullSecretConfig();
    const rawSecrets = [
      'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_WHSEC',
      'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_HA',
      'MOCK_NC_ROOM_SECRET',
      'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_NC_BOT',
      'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_DISC',
      '123456789:MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TG',
      'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TG',
      'MOCK_URL_PASS_SECRET',
      'MOCK_QUERY_TOKEN',
      'MOCK_HEADER_BEARER',
      'MOCK_HEADER_APIKEY',
      'MOCK_CUSTOM_SECRET'
    ];

    let haSyncRestore: PropertyRestore | null = null;
    try {
      const haModule = await import('../services/ha-sync.service.js');
      haSyncRestore = stubMethod(haModule.HomeAssistantSyncService.prototype, 'restart', async () => {});
    } catch {
      // Ignored in environments where native bcrypt prevents loading server.ts transitively
    }

    const restores = [
      stubMethod(NotificationService, 'getConfigAsync', async () => cloneConfig(store)),
      stubMethod(NotificationService, 'saveConfigAsync', async (partial: Partial<NotificationConfig>) => {
        store = {
          ...store,
          ...partial,
          homeAssistant: { ...store.homeAssistant!, ...partial.homeAssistant },
          nextcloudTalk: { ...store.nextcloudTalk!, ...partial.nextcloudTalk },
          discord: { ...store.discord!, ...partial.discord },
          telegram: { ...store.telegram!, ...partial.telegram },
          genericWebhook: { ...store.genericWebhook!, ...partial.genericWebhook }
        };
        return cloneConfig(store);
      }),
      stubMethod(prisma.auditLog, 'create', async () => ({ id: 'audit-sec3' }))
    ];

    const operatorServer = await startTestServer(createNotificationTestApp(UserRole.OPERATOR));
    const adminServer = await startTestServer(createNotificationTestApp(UserRole.ADMIN));

    try {
      // 1. GET as OPERATOR
      const getOpResp = await fetch(`${operatorServer.baseUrl}/notifications`);
      assert.equal(getOpResp.status, 200);
      const getOpBody: { settings: NotificationConfig } = await getOpResp.json();
      const getJson = JSON.stringify(getOpBody);

      for (const secret of rawSecrets) {
        assert.equal(getJson.includes(secret), false, `GET ne doit jamais exposer ${secret}`);
      }
      assert.equal(getOpBody.settings.webhookSecret, '••••••••');
      assert.equal(getOpBody.settings.homeAssistant?.token, '••••••••');
      assert.equal(getOpBody.settings.nextcloudTalk?.botSecret, '••••••••');
      assert.equal(
        getOpBody.settings.nextcloudTalk?.roomTokenOrWebhook,
        'https://cloud.example.lan/ocs/v2.php/apps/spreed/api/v1/chat/••••••••'
      );
      assert.equal(
        getOpBody.settings.discord?.webhookUrl,
        'https://discord.com/api/webhooks/123456789012345678/••••••••'
      );
      assert.equal(getOpBody.settings.telegram?.botToken, '••••••••');
      assert.equal(
        getOpBody.settings.genericWebhook?.webhookUrl,
        'https://••••••••@n8n.example.lan/webhook/events?token=••••••••&env=prod'
      );
      assert.deepEqual(getOpBody.settings.genericWebhook?.customHeaders, {
        Authorization: '••••••••',
        'X-API-Key': '••••••••',
        'X-Custom-Token': '••••••••'
      });

      // 2. PUT echoing back full GET payload with non-secret edits
      const putPayload = cloneConfig(getOpBody.settings);
      putPayload.publicUrl = 'https://new-domain.example.lan';
      putPayload.discord = {
        enabled: false,
        webhookUrl: getOpBody.settings.discord!.webhookUrl
      };

      const putResp = await fetch(`${adminServer.baseUrl}/notifications`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(putPayload)
      });
      assert.equal(putResp.status, 200);
      const putBody: { message: string; settings: NotificationConfig } = await putResp.json();
      const putJson = JSON.stringify(putBody);

      for (const secret of rawSecrets) {
        assert.equal(putJson.includes(secret), false, `PUT ne doit jamais renvoyer ${secret}`);
      }
      assert.equal(putBody.settings.publicUrl, 'https://new-domain.example.lan');
      assert.equal(putBody.settings.discord?.enabled, false);
      assert.equal(
        putBody.settings.discord?.webhookUrl,
        'https://discord.com/api/webhooks/123456789012345678/••••••••'
      );
      assert.deepEqual(putBody.settings.genericWebhook?.customHeaders, {
        Authorization: '••••••••',
        'X-API-Key': '••••••••',
        'X-Custom-Token': '••••••••'
      });

      // 3. Stored vault secrets must remain 100% intact (never overwritten by '••••••••')
      assert.equal(store.webhookSecret, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_WHSEC');
      assert.equal(store.homeAssistant?.token, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_HA');
      assert.equal(
        store.nextcloudTalk?.roomTokenOrWebhook,
        'https://cloud.example.lan/ocs/v2.php/apps/spreed/api/v1/chat/MOCK_NC_ROOM_SECRET'
      );
      assert.equal(store.nextcloudTalk?.botSecret, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_NC_BOT');
      assert.equal(
        store.discord?.webhookUrl,
        'https://discord.com/api/webhooks/123456789012345678/MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_DISC'
      );
      assert.equal(store.telegram?.botToken, '123456789:MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TG');
      assert.equal(
        store.genericWebhook?.webhookUrl,
        'https://hookuser:MOCK_URL_PASS_SECRET@n8n.example.lan/webhook/events?token=MOCK_QUERY_TOKEN&env=prod'
      );
      assert.deepEqual(store.genericWebhook?.customHeaders, {
        Authorization: 'Bearer MOCK_HEADER_BEARER',
        'X-API-Key': 'MOCK_HEADER_APIKEY',
        'X-Custom-Token': 'MOCK_CUSTOM_SECRET'
      });

      // 4. Partial customHeaders edit: preserve Authorization, rotate X-API-Key, remove X-Custom-Token, ignore forged masked key
      const headerUpdateResp = await fetch(`${adminServer.baseUrl}/notifications`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          genericWebhook: {
            enabled: true,
            webhookUrl: getOpBody.settings.genericWebhook?.webhookUrl,
            customHeaders: {
              Authorization: '••••••••',
              'X-API-Key': 'MOCK_ROTATED_APIKEY',
              'X-Unknown-Mask': '••••••••'
            }
          }
        })
      });
      assert.equal(headerUpdateResp.status, 200);
      assert.deepEqual(store.genericWebhook?.customHeaders, {
        Authorization: 'Bearer MOCK_HEADER_BEARER',
        'X-API-Key': 'MOCK_ROTATED_APIKEY'
      });

      // 5. Explicit clearing of every secret via empty string ("") and empty customHeaders ({})
      const clearResp = await fetch(`${adminServer.baseUrl}/notifications`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookSecret: '',
          homeAssistant: { enabled: false, url: 'https://ha.example.lan:8123', token: '' },
          nextcloudTalk: { enabled: false, url: 'https://cloud.example.lan', roomTokenOrWebhook: '', botSecret: '' },
          discord: { enabled: false, webhookUrl: '' },
          telegram: { enabled: false, botToken: '', chatId: '' },
          genericWebhook: { enabled: false, webhookUrl: '', customHeaders: {} }
        })
      });
      assert.equal(clearResp.status, 200);
      assert.equal(store.webhookSecret, '');
      assert.equal(store.homeAssistant?.token, '');
      assert.equal(store.nextcloudTalk?.roomTokenOrWebhook, '');
      assert.equal(store.nextcloudTalk?.botSecret, '');
      assert.equal(store.discord?.webhookUrl, '');
      assert.equal(store.telegram?.botToken, '');
      assert.equal(store.genericWebhook?.webhookUrl, '');
      assert.deepEqual(store.genericWebhook?.customHeaders, {});
    } finally {
      await operatorServer.close();
      await adminServer.close();
      restores.forEach((r) => r.restore());
      haSyncRestore?.restore();
    }
  });

  await t.test('POST /notifications/test résout Discord/Nextcloud/Generic masqués sans fuite inter-URL', async () => {
    const store = buildFullSecretConfig();
    const capturedTests: Array<{ channel: string; config: Record<string, unknown> }> = [];

    const restores = [
      stubMethod(NotificationService, 'getConfigAsync', async () => cloneConfig(store)),
      stubMethod(
        NotificationService,
        'testChannel',
        async (channel: string, cfg: Record<string, unknown>) => {
          capturedTests.push({ channel, config: cfg });
          return { success: true, message: 'ok' };
        }
      )
    ];

    const { baseUrl, close } = await startTestServer(createNotificationTestApp(UserRole.ADMIN));

    try {
      // Discord masked URL resolves to stored webhookUrl
      const discordRes = await fetch(`${baseUrl}/notifications/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'discord',
          config: { enabled: true, webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/••••••••' }
        })
      });
      assert.equal(discordRes.status, 200);
      assert.equal(capturedTests[0].config.webhookUrl, store.discord?.webhookUrl);

      // Nextcloud masked room & secret resolve to stored values
      const ncRes = await fetch(`${baseUrl}/notifications/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'nextcloudTalk',
          config: {
            enabled: true,
            url: 'https://cloud.example.lan',
            roomTokenOrWebhook: 'https://cloud.example.lan/ocs/v2.php/apps/spreed/api/v1/chat/••••••••',
            botSecret: '••••••••'
          }
        })
      });
      assert.equal(ncRes.status, 200);
      assert.equal(capturedTests[1].config.roomTokenOrWebhook, store.nextcloudTalk?.roomTokenOrWebhook);
      assert.equal(capturedTests[1].config.botSecret, store.nextcloudTalk?.botSecret);

      // Generic webhook with masked URL resolves URL + customHeaders when URL matches stored target
      const gwSameRes = await fetch(`${baseUrl}/notifications/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'genericWebhook',
          config: {
            enabled: true,
            webhookUrl: 'https://••••••••@n8n.example.lan/webhook/events?token=••••••••&env=prod',
            customHeaders: {
              Authorization: '••••••••',
              'X-API-Key': '••••••••'
            }
          }
        })
      });
      assert.equal(gwSameRes.status, 200);
      assert.equal(capturedTests[2].config.webhookUrl, store.genericWebhook?.webhookUrl);
      assert.deepEqual(capturedTests[2].config.customHeaders, {
        Authorization: 'Bearer MOCK_HEADER_BEARER',
        'X-API-Key': 'MOCK_HEADER_APIKEY'
      });

      // Generic webhook pointing to a different URL must NOT inject stored customHeaders
      const gwSwapRes = await fetch(`${baseUrl}/notifications/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'genericWebhook',
          config: {
            enabled: true,
            webhookUrl: 'https://other-endpoint.example.lan/hook',
            customHeaders: {
              Authorization: '••••••••',
              'X-Trace': 'plain-value'
            }
          }
        })
      });
      assert.equal(gwSwapRes.status, 200);
      assert.equal(capturedTests[3].config.webhookUrl, 'https://other-endpoint.example.lan/hook');
      assert.deepEqual(capturedTests[3].config.customHeaders, {
        'X-Trace': 'plain-value'
      });
    } finally {
      await close();
      restores.forEach((r) => r.restore());
    }
  });
});
