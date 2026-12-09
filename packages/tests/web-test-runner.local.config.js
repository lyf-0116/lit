/**
 * Local-only test runner config that reuses the shared config but launches the
 * system Google Chrome via its executable path, for environments where the
 * Playwright-managed browser builds are unavailable. Not part of the build.
 */
import baseConfig from './web-test-runner.config.js';
import {playwrightLauncher} from '@web/test-runner-playwright';

export default {
  ...baseConfig,
  browsers: [
    playwrightLauncher({
      product: 'chromium',
      launchOptions: {
        executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
        args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'],
      },
    }),
  ],
};
