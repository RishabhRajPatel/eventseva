// Runs after the test framework: leave no toast, dialog or upload behind between tests.
// Everything is required lazily, so a test file's own jest.mock (haptics, image manipulator…) still applies.
import { act, configure } from '@testing-library/react-native';

/**
 * How long `findBy*` and `waitFor` wait before giving up.
 *
 * The library's default is one second, which is generous on an idle machine and not on a busy one:
 * with the suite spread across workers, a screen that waits on two queries can take longer than
 * that to settle, and the test fails with "unable to find" for a screen that was only slow. The
 * symptom is a suite that is green with `--runInBand` and red without it, on a machine that was
 * doing something else — which is a report about the host, not about the app.
 *
 * Jest's own per-test timeout (30s, in package.json) is still the real deadline, so a genuinely
 * stuck screen still fails; it just fails for the right reason.
 */
configure({ asyncUtilTimeout: 5_000 });

afterEach(async () => {
  await act(async () => {
    (require('../lib/toast') as typeof import('../lib/toast')).hideToast();
    (require('../lib/confirm') as typeof import('../lib/confirm')).answerConfirm(false);
    (require('../lib/network') as typeof import('../lib/network')).offlineStore.set(false);
    (require('../lib/uploadQueue') as typeof import('../lib/uploadQueue')).mediaUploads.clear();
  });
});

// expo-video is native-only: a stand-in player that records what it was asked to do.
jest.mock('expo-video', () => {
  const { View } = require('react-native');
  return {
    useVideoPlayer: (source: unknown, setup?: (p: object) => void) => {
      const player = { source, loop: true, play: jest.fn(), pause: jest.fn() };
      setup?.(player);
      return player;
    },
    VideoView: (props: object) => require('react').createElement(View, props),
  };
});

// expo-location is native-only: a phone standing in Civil Lines, Prayagraj.
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  hasServicesEnabledAsync: jest.fn(async () => true),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: { latitude: 25.4484123, longitude: 81.8406456 } })),
}));
