import { registerPlugin } from '@capacitor/core';

const RPHubUpdater = registerPlugin('RPHubUpdater', {
  web: {
    async getAppInfo() {
      return { versionName: '', versionCode: 0, buildFlavor: 'stable', platform: 'web' };
    },
    async getSettings() {
      return { channel: 'off', notifyChannel: 'both', dismissedTag: '' };
    },
    async setSettings() {
      return { channel: 'off', notifyChannel: 'both', dismissedTag: '' };
    },
    async checkForUpdate() {
      return { status: 'disabled', currentVersion: '', checkedAt: Date.now() };
    },
    async getNotificationPermission() {
      return { state: 'not_required' };
    },
    async requestNotificationPermission() {
      return { state: 'denied' };
    },
    async openNotificationSettings() {},
    async openReleasePage() {},
  },
});

export default RPHubUpdater;
export { RPHubUpdater };
