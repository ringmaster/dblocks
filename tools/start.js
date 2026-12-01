// Builds the page and serves it with the library on this computer.
//
// Usage:
//   npm start                     serve, and update the library in the background
//   npm start -- --skip-library   serve without updating the library
//
// Without usable settings in dblocks.config.json, the page shows a setup form.
// The form saves the settings and starts the library build (see local-api.js).
// The library build is incremental, so a later start only handles new or changed files.

// The version is checked before anything else loads, because Vite fails with
// an unclear error on an older Node.js.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`The catalog needs Node.js 22.12 or later, and this is ${process.versions.node}. Install the LTS version from https://nodejs.org.`);
  process.exit(1);
}

const { build, preview } = await import('vite');
const { loadConfig, projectDir } = await import('./config.js');
const { createLibraryRunner } = await import('./library-runner.js');
const { localApi, readStatus } = await import('./local-api.js');

async function start(argv) {
  // A broken config file must not stop the server; the setup form reports it.
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.warn(`${error.message}\nThe default address is used, and the page shows the setup form.`);
    config = { host: '127.0.0.1', port: 8080, path: null };
  }

  console.log('Building the page');
  await build({ root: projectDir, logLevel: 'warn' });

  const runner = createLibraryRunner();
  runner.onFinish((status) => {
    const { log, error } = runner.state;
    if (status === 'done') console.log(`Library ready: ${log.filter((line) => line.startsWith('Wrote catalog.json')).join('') || 'done'}`);
    else console.error(`${error}\n${log.slice(-10).join('\n')}`);
  });

  const server = await preview({
    root: projectDir,
    plugins: [localApi({ runner, ...(config.path ? { configPath: config.path } : {}) })],
    preview: { host: config.host, port: config.port, strictPort: true }
  });

  const status = config.path ? readStatus(config.path, runner) : { configured: false };
  if (!status.configured) {
    console.log('\nOpen the page to choose your STL folder.');
  } else if (argv.includes('--skip-library') && status.hasCatalog) {
    console.log('\nServing the library without checking for new files.');
  } else {
    console.log(`\nUpdating the library from ${status.settings.stlFolder} in the background.`);
    runner.start(status.settings);
  }

  console.log('The catalog is running. Press Ctrl+C to stop it.');
  server.printUrls();
}

try {
  await start(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
