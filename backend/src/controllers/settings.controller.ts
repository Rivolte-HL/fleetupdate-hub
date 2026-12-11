import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../middlewares/auth.middleware.js';
import { NotificationService } from '../core/notification.service.js';
import { logAuditEvent } from '../middlewares/audit.middleware.js';
import { rootLogger } from '../core/logger.js';
import {
  redactNotificationConfig,
  mergeNotificationSettings,
  resolveTestChannelConfig
} from '../core/notification-redaction.js';

const logger = rootLogger.child('SettingsController');

export class SettingsController {
  public static async getNotificationSettings(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const cfg = await NotificationService.getConfigAsync();
      res.status(200).json({ settings: redactNotificationConfig(cfg) });
    } catch (err) {
      next(err);
    }
  }

  public static async updateNotificationSettings(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const current = await NotificationService.getConfigAsync();
      const mergedUpdates = mergeNotificationSettings(current, req.body);

      const saved = await NotificationService.saveConfigAsync(mergedUpdates);
      await logAuditEvent(req, 'NOTIFICATION_SETTINGS_UPDATED', 'SYSTEM', 'notifications', {
        enabled: saved.enabled
      });

      // Immediately restart Home Assistant Sync Service so modified config, allowHaTrigger flag, or URLs take effect
      try {
        const { HomeAssistantSyncService } = await import('../services/ha-sync.service.js');
        await HomeAssistantSyncService.getInstance().restart();
      } catch (haErr: unknown) {
        // Log warning but don't fail HTTP response
        logger.warn('HomeAssistantSyncService restart warning', {
          reason: haErr instanceof Error ? haErr.message : String(haErr)
        });
      }

      res.status(200).json({
        message: 'Notification settings saved and encrypted in vault successfully.',
        settings: redactNotificationConfig(saved)
      });
    } catch (err) {
      next(err);
    }
  }

  public static async testNotificationChannel(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const { channel, config: testCfg } = req.body;

      if (!channel) {
        res.status(400).json({ error: 'CHANNEL_REQUIRED', message: 'Channel parameter is required.' });
        return;
      }

      const current = await NotificationService.getConfigAsync();
      const resolvedConfig = resolveTestChannelConfig(channel, testCfg, current);

      const result = await NotificationService.testChannel(channel, resolvedConfig);

      if (!result.success) {
        res.status(400).json({
          success: false,
          error: 'TEST_NOTIFICATION_FAILED',
          message: result.message
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: result.message
      });
    } catch (err) {
      next(err);
    }
  }
}
