/**
 * Local-only test runner config that emulates a browser without constructable
 * / adopted style sheets: an init script runs before any page module and
 * removes the `adoptedStyleSheets` document capability plus CSSStyleSheet
 * `replace`/`replaceSync`, forcing Lit's `<style>`-element fallback path.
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
      },
      createBrowserContext: async ({browser}) => {
        const context = await browser.newContext();
        await context.addInitScript(() => {
          delete Document.prototype.adoptedStyleSheets;
          delete CSSStyleSheet.prototype.replace;
          delete CSSStyleSheet.prototype.replaceSync;
        });
        return context;
      },
      createPage: ({context}) => context.newPage(),
    }),
  ],
};
