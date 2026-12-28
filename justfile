# List available recipes.
_default:
    @"{{just_executable()}}" --list

# Run the fast Node.js test suite (no browser or MIDI).
test:
    npm test

# After just install, check devenv's Chromium or download and check Playwright's pinned headless shell.
install-browser:
    #!/usr/bin/env sh
    set -eu
    if [ -z "${FP10_CHROMIUM_EXECUTABLE:-}" ]; then
        npm exec --no -- playwright install --only-shell chromium
    fi
    node --input-type=module -e '
        import { chromium } from "@playwright/test";
        const browser = await chromium.launch({ executablePath: process.env.FP10_CHROMIUM_EXECUTABLE });
        const version = browser.version();
        await browser.close();
        console.log(`Playwright launched Chromium ${version}`);
    '

# Run emulated FP-10 tests with devenv's Chromium or Playwright's installed headless shell.
test-browser:
    npm run test-browser

# Serve the app on IPv4 loopback only.
[positional-arguments]
server port="8000":
    exec node server.mjs "$1"

# Install the locked local development tools.
install:
    npm ci

# Lint JavaScript modules, including Node and browser tests.
lint:
    npm run lint

# Format source and tooling files in place.
format:
    npm run format

# Check formatting without changing files.
format-check:
    npm run format-check
