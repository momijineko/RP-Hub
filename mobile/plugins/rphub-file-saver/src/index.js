import { registerPlugin } from '@capacitor/core';

const RPHubFileSaver = registerPlugin('RPHubFileSaver', {
  web: {
    async saveFile() {
      return { saved: false, unsupported: true };
    },
  },
});

export default RPHubFileSaver;
export { RPHubFileSaver };
