import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express, { NextFunction, Request, Response } from 'express';
import { HostType, UserRole } from '@prisma/client';
import { prisma } from '../core/prisma.client.js';
import { EncryptionService } from '../core/encryption.service.js';
import { HostsService } from '../services/hosts.service.js';
import { VaultService } from '../services/vault.service.js';
import { NotificationConfig, NotificationService } from '../core/notification.service.js';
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
      userId: '00000000-0000-0000-0000-000000000001',
      email: 'admin@test.local',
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

function buildBaselineNotificationConfig(): NotificationConfig {
  return {
    enabled: true,
    publicUrl: 'https://fleet.example.test',
    webhookSecret: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_WHSEC_99',
    homeAssistant: {
      enabled: true,
      url: 'https://ha.example.test',
      token: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_HA_TOKEN',
      notifyService: 'notify.mobile_app_test',
      enableActions: true,
      publicUrl: 'https://fleet.example.test',
      syncEntitiesEnabled: true,
      allowHaTrigger: false,
      pollIntervalSeconds: 10
    },
    nextcloudTalk: {
      enabled: true,
      url: 'https://cloud.example.test',
      roomTokenOrWebhook: 'room_token_test_value',
      botSecret: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_NC_BOT'
    },
    discord: {
      enabled: true,
      webhookUrl: 'https://discord.com/api/webhooks/111111111111111111/MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_DISC'
    },
    telegram: {
      enabled: true,
      botToken: '123456:MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TG',
      chatId: '-100123456789'
    },
    genericWebhook: {
      enabled: false,
      webhookUrl: 'https://hooks.example.test/events',
      customHeaders: {
        'X-Event-Source': 'fleetupdate'
      }
    }
  };
}

test('Caractérisation SEC-001 & SEC-003 — Hosts, Vault et Settings notifications', async (t) => {
  await t.test('HostsService.createHost chiffre les credentials en AES-256-GCM et préserve authType', async () => {
    let capturedCredentialData: Record<string, unknown> | null = null;
    const hostRecord = {
      id: '11111111-1111-1111-1111-111111111111',
      name: 'truenas-01',
      description: 'Primary NAS',
      adapterType: HostType.TRUENAS,
      endpointUrl: 'https://192.0.2.10',
      port: 443,
      isOnline: true,
      lastCheckAt: null,
      requiresReboot: false,
      availableUpdatesCount: 0,
      currentVersion: null,
      targetVersion: null,
      metadata: { allowSelfSigned: true },
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z')
    };

    const restores = [
      stubMethod(prisma.host, 'create', async () => hostRecord),
      stubMethod(prisma.credential, 'create', async (args: { data: Record<string, unknown> }) => {
        capturedCredentialData = args.data;
        return {
          id: 'cred-1',
          hostId: hostRecord.id,
          encryptedPayload: String(args.data.encryptedPayload),
          authType: String(args.data.authType),
          keyFingerprint: typeof args.data.keyFingerprint === 'string' ? args.data.keyFingerprint : null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z')
        };
      })
    ];

    try {
      const result = await HostsService.createHost({
        name: 'truenas-01',
        description: 'Primary NAS',
        adapterType: HostType.TRUENAS,
        endpointUrl: 'https://192.0.2.10',
        port: 443,
        metadata: { allowSelfSigned: true },
        credentials: {
          authType: 'API_KEY',
          apiKey: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TRUENAS'
        }
      });

      assert.equal(result.id, hostRecord.id);
      assert.ok(capturedCredentialData, 'credential.create doit être appelé');
      const credData: Record<string, unknown> = capturedCredentialData;
      assert.equal(credData.hostId, hostRecord.id);
      assert.equal(credData.authType, 'API_KEY');
      const encryptedPayload = String(credData.encryptedPayload);
      assert.equal(encryptedPayload.includes('MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TRUENAS'), false);
      const decrypted = EncryptionService.decryptObject<Record<string, string>>(encryptedPayload);
      assert.equal(decrypted.apiKey, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TRUENAS');
    } finally {
      restores.forEach((r) => r.restore());
    }
  });

  await t.test('HostsService.listHosts et getHostById préservent métadonnées, credential et sérialisent BigInt', async () => {
    const updatedAt = new Date('2026-01-02T00:00:00Z');
    const hostRow = {
      id: '22222222-2222-2222-2222-222222222222',
      name: 'pve-01',
      description: 'Proxmox node',
      adapterType: HostType.PROXMOX,
      endpointUrl: 'https://192.0.2.20',
      port: 8006,
      isOnline: true,
      lastCheckAt: null,
      requiresReboot: false,
      availableUpdatesCount: 2,
      currentVersion: '8.2.0',
      targetVersion: '8.2.4',
      metadata: { node: 'pve' },
      createdAt: updatedAt,
      updatedAt,
      credential: {
        id: 'cred-2',
        authType: 'API_TOKEN',
        keyFingerprint: 'sha256:0123456789abcdef',
        updatedAt
      },
      updateTasks: [],
      backupRecords: [
        {
          id: 'backup-1',
          hostId: '22222222-2222-2222-2222-222222222222',
          taskId: null,
          snapshotIdentifier: 'snap-1',
          backupType: 'ZFS_SNAPSHOT',
          sizeBytes: BigInt(4096),
          isProtected: false,
          expiresAt: null,
          status: 'VALID',
          createdAt: updatedAt
        }
      ]
    };

    const restores = [
      stubMethod(prisma.host, 'findMany', async () => [hostRow]),
      stubMethod(prisma.host, 'findUnique', async () => hostRow)
    ];

    try {
      const hosts = await HostsService.listHosts();
      assert.equal(hosts.length, 1);
      assert.equal(hosts[0].name, 'pve-01');
      assert.deepEqual(hosts[0].metadata, { node: 'pve' });

      const detail = await HostsService.getHostById(hostRow.id);
      assert.ok(detail);
      assert.equal(detail.credential?.id, 'cred-2');
      assert.equal(detail.credential?.authType, 'API_TOKEN');
      assert.equal(detail.credential?.updatedAt.toISOString(), updatedAt.toISOString());
      assert.equal(detail.backupRecords[0].sizeBytes, '4096');
    } finally {
      restores.forEach((r) => r.restore());
    }
  });

  await t.test('VaultService.rotateHostSecret chiffre la rotation en AES-256-GCM avec hostId et authType', async () => {
    let capturedUpsert: {
      where: { hostId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    } | null = null;

    const restore = stubMethod(
      prisma.credential,
      'upsert',
      async (args: {
        where: { hostId: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        capturedUpsert = args;
        return {
          id: 'cred-3',
          hostId: args.where.hostId,
          encryptedPayload: String(args.update.encryptedPayload),
          authType: String(args.update.authType),
          keyFingerprint: typeof args.update.keyFingerprint === 'string' ? args.update.keyFingerprint : null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z')
        };
      }
    );

    try {
      const hostId = '33333333-3333-3333-3333-333333333333';
      const rotated = await VaultService.rotateHostSecret({
        hostId,
        credentials: {
          authType: 'BEARER_TOKEN',
          apiKey: 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_ROTATED'
        }
      });

      assert.equal(rotated.hostId, hostId);
      assert.ok(capturedUpsert);
      const upsertArgs: {
        where: { hostId: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      } = capturedUpsert;
      assert.equal(upsertArgs.where.hostId, hostId);
      assert.equal(upsertArgs.create.authType, 'BEARER_TOKEN');
      assert.equal(upsertArgs.update.authType, 'BEARER_TOKEN');
      const decrypted = EncryptionService.decryptObject<Record<string, string>>(
        String(upsertArgs.update.encryptedPayload)
      );
      assert.equal(decrypted.apiKey, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_ROTATED');
    } finally {
      restore.restore();
    }
  });

  await t.test('SettingsController GET/PUT préserve les champs non sensibles, masque et gère la préservation/effacement des secrets connus', async () => {
    let store = buildBaselineNotificationConfig();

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
      stubMethod(prisma.auditLog, 'create', async () => ({ id: 'audit-1' }))
    ];

    const { baseUrl, close } = await startTestServer(createNotificationTestApp(UserRole.ADMIN));

    try {
      // 1. GET behavior
      const getResp = await fetch(`${baseUrl}/notifications`);
      assert.equal(getResp.status, 200);
      const getBody: { settings: NotificationConfig } = await getResp.json();
      assert.equal(getBody.settings.enabled, true);
      assert.equal(getBody.settings.publicUrl, 'https://fleet.example.test');
      assert.equal(getBody.settings.homeAssistant?.url, 'https://ha.example.test');
      assert.equal(getBody.settings.homeAssistant?.notifyService, 'notify.mobile_app_test');
      assert.equal(getBody.settings.telegram?.chatId, '-100123456789');
      assert.ok(getBody.settings.webhookSecret?.includes('••••'));
      assert.notEqual(getBody.settings.webhookSecret, store.webhookSecret);
      assert.ok(getBody.settings.homeAssistant?.token.includes('••••'));
      assert.ok(getBody.settings.nextcloudTalk?.botSecret?.includes('••••'));
      assert.ok(getBody.settings.telegram?.botToken.includes('••••'));

      // 2. PUT with masked placeholders + non-secret edit
      const putPreserveResp = await fetch(`${baseUrl}/notifications`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: false,
          publicUrl: 'https://updated.example.test',
          webhookSecret: getBody.settings.webhookSecret,
          homeAssistant: {
            ...getBody.settings.homeAssistant,
            token: '••••••••'
          },
          nextcloudTalk: {
            ...getBody.settings.nextcloudTalk,
            botSecret: '••••••••'
          },
          telegram: {
            ...getBody.settings.telegram,
            botToken: '••••••••'
          }
        })
      });
      assert.equal(putPreserveResp.status, 200);
      assert.equal(store.enabled, false);
      assert.equal(store.publicUrl, 'https://updated.example.test');
      assert.equal(store.webhookSecret, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_WHSEC_99');
      assert.equal(store.homeAssistant?.token, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_HA_TOKEN');
      assert.equal(store.nextcloudTalk?.botSecret, 'MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_NC_BOT');
      assert.equal(store.telegram?.botToken, '123456:MOCK_TEST_KEY_DO_NOT_USE_IN_PROD_TG');

      // 3. PUT explicit clearing
      const putClearResp = await fetch(`${baseUrl}/notifications`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          homeAssistant: {
            ...getBody.settings.homeAssistant,
            token: ''
          }
        })
      });
      assert.equal(putClearResp.status, 200);
      assert.equal(store.homeAssistant?.token, '');
    } finally {
      await close();
      restores.forEach((r) => r.restore());
      haSyncRestore?.restore();
    }
  });
});
