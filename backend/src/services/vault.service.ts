import { prisma } from '../core/prisma.client.js';
import { EncryptionService } from '../core/encryption.service.js';
import { computeSafeKeyFingerprint, sanitizeKeyFingerprint } from '../core/credential-fingerprint.js';

export interface RotateSecretInput {
  hostId: string;
  credentials: Record<string, any>;
}

export class VaultService {
  public static async listVaultEntries() {
    const entries = await prisma.credential.findMany({
      select: {
        id: true,
        hostId: true,
        authType: true,
        keyFingerprint: true,
        createdAt: true,
        updatedAt: true,
        host: {
          select: { id: true, name: true, adapterType: true, endpointUrl: true }
        }
      },
      orderBy: { updatedAt: 'desc' }
    });

    return entries.map((entry) => ({
      ...entry,
      keyFingerprint: sanitizeKeyFingerprint(entry.keyFingerprint)
    }));
  }

  public static async rotateHostSecret(input: RotateSecretInput) {
    const { hostId, credentials } = input;
    const encryptedPayload = EncryptionService.encryptObject(credentials);
    const authType = credentials.authType || 'API_SECRET';
    const keyFingerprint = computeSafeKeyFingerprint(credentials);

    const updated = await prisma.credential.upsert({
      where: { hostId },
      create: {
        hostId,
        encryptedPayload,
        authType,
        keyFingerprint
      },
      update: {
        encryptedPayload,
        authType,
        keyFingerprint
      }
    });

    return {
      ...updated,
      keyFingerprint: sanitizeKeyFingerprint(updated.keyFingerprint)
    };
  }
}
