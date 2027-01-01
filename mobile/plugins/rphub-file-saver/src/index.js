import { registerPlugin } from '@capacitor/core';

const RPHubFileSaver = registerPlugin('RPHubFileSaver', {
  web: {
    async beginSave() {
      return { saved: false, unsupported: true };
    },
    async appendChunk() {
      return { saved: false, unsupported: true };
    },
    async finishSave() {
      return { saved: false, unsupported: true };
    },
    async abortSave() {
      return { aborted: false, unsupported: true };
    },
  },
});

export default RPHubFileSaver;
export { RPHubFileSaver };
