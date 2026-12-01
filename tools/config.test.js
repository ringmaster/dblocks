import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkStlFolder, loadConfig, pathExample, saveSettings, validateSettings } from './config.js';

let root;
let path;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dblocks-config-'));
  path = join(root, 'dblocks.config.json');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const write = (settings) => writeFileSync(path, typeof settings === 'string' ? settings : JSON.stringify(settings));

describe('loadConfig', () => {
  it('gives the defaults when there is no file', () => {
    const config = loadConfig(path);
    expect(config).toMatchObject({ found: false, stlFolder: null, libraryFolder: join(root, 'library'), host: '127.0.0.1', port: 8080, deployFolder: null });
  });

  it('makes relative folders relative to the config file and keeps absolute ones', () => {
    write({ stlFolder: 'stls', libraryFolder: '/srv/library', deployFolder: '../site' });
    const config = loadConfig(path);
    expect(config.found).toBe(true);
    expect(config.stlFolder).toBe(join(root, 'stls'));
    expect(config.libraryFolder).toBe('/srv/library');
    expect(config.deployFolder).toBe(join(root, '..', 'site'));
  });

  it('reads host and port', () => {
    write({ host: '0.0.0.0', port: 3000 });
    expect(loadConfig(path)).toMatchObject({ host: '0.0.0.0', port: 3000 });
  });

  it('refuses a file that is not valid JSON', () => {
    write('{ "stlFolder": ');
    expect(() => loadConfig(path)).toThrow(/not valid JSON/);
  });

  it('refuses a file that is not one object', () => {
    write('["stls"]');
    expect(() => loadConfig(path)).toThrow(/one JSON object/);
  });

  it('refuses a folder that is not text', () => {
    write({ stlFolder: 5 });
    expect(() => loadConfig(path)).toThrow(/"stlFolder" must be text/);
    write({ libraryFolder: '' });
    expect(() => loadConfig(path)).toThrow(/"libraryFolder" must be text/);
  });

  it('refuses a port that is not a whole number from 1 to 65535', () => {
    for (const port of ['8080', 0, 70000, 80.5]) {
      write({ port });
      expect(() => loadConfig(path)).toThrow(/"port"/);
    }
  });
});

describe('checkStlFolder', () => {
  it('asks for a config file when there is none', () => {
    expect(() => checkStlFolder(loadConfig(path))).toThrow(/No dblocks.config.json found/);
  });

  it('asks for stlFolder when it is not set', () => {
    write({});
    expect(() => checkStlFolder(loadConfig(path))).toThrow(/Set "stlFolder"/);
  });

  it('refuses a folder that does not exist, or a file', () => {
    write({ stlFolder: 'missing' });
    expect(() => checkStlFolder(loadConfig(path))).toThrow(/not a folder/);
    writeFileSync(join(root, 'file.stl'), '');
    write({ stlFolder: 'file.stl' });
    expect(() => checkStlFolder(loadConfig(path))).toThrow(/not a folder/);
  });

  it('accepts a folder that exists', () => {
    mkdirSync(join(root, 'stls'));
    write({ stlFolder: 'stls' });
    expect(() => checkStlFolder(loadConfig(path))).not.toThrow();
  });
});

describe('validateSettings', () => {
  const stl = () => {
    mkdirSync(join(root, 'stls', 'sub'), { recursive: true });
    writeFileSync(join(root, 'stls', 'sub', 'MT1-001.stl'), 'solid');
    return join(root, 'stls');
  };
  const check = (input) => validateSettings(input, { home: root, base: join(root, 'project') });

  it('accepts an STL folder with an STL in a subfolder, and puts a relative library in the project folder', () => {
    const result = check({ stlFolder: stl(), libraryFolder: 'library' });
    expect(result).toEqual({ values: { stlFolder: join(root, 'stls'), libraryFolder: join(root, 'project', 'library') }, errors: {} });
  });

  it('uses the default library folder when it is blank, and trims spaces', () => {
    const result = check({ stlFolder: `  ${stl()}  `, libraryFolder: '  ' });
    expect(result.values).toEqual({ stlFolder: join(root, 'stls'), libraryFolder: join(root, 'project', 'library') });
  });

  it('removes quotes around a folder, as Windows Explorer adds them', () => {
    const stlFolder = stl();
    expect(check({ stlFolder: `"${stlFolder}"`, libraryFolder: ` '${join(root, 'library')}' ` }).values).toEqual({ stlFolder, libraryFolder: join(root, 'library') });
  });

  it('gives an example path for this kind of computer', () => {
    expect(validateSettings({ stlFolder: 'stls' }, { platform: 'win32' }).errors.stlFolder).toContain('C:\\Users\\you\\Downloads\\Dungeon Blocks');
    expect(pathExample('darwin')).toBe('/Users/you/Downloads/Dungeon Blocks');
    expect(pathExample('linux')).toBe('/home/you/Downloads/Dungeon Blocks');
  });

  it('expands ~ to the home folder', () => {
    stl();
    expect(check({ stlFolder: '~/stls', libraryFolder: '~/library' }).values).toEqual({ stlFolder: join(root, 'stls'), libraryFolder: join(root, 'library') });
  });

  it('needs an STL folder that is a full path, exists, and holds STL files', () => {
    expect(check({}).errors.stlFolder).toMatch(/Enter the folder/);
    expect(check({ stlFolder: 42 }).errors.stlFolder).toMatch(/Enter the folder/);
    expect(check({ stlFolder: 'stls' }).errors.stlFolder).toMatch(/full path/);
    expect(check({ stlFolder: join(root, 'missing') }).errors.stlFolder).toMatch(/does not exist/);
    mkdirSync(join(root, 'empty'));
    expect(check({ stlFolder: join(root, 'empty') }).errors.stlFolder).toMatch(/no STL files/);
    expect(check({ stlFolder: join(root, 'missing') }).values.stlFolder).toBeNull();
  });

  it('refuses a library inside the STL folder, or one that holds it', () => {
    const stlFolder = stl();
    expect(check({ stlFolder, libraryFolder: join(stlFolder, 'library') }).errors.libraryFolder).toMatch(/inside the STL folder/);
    expect(check({ stlFolder, libraryFolder: stlFolder }).errors.libraryFolder).toMatch(/inside the STL folder/);
    expect(check({ stlFolder, libraryFolder: root }).errors.libraryFolder).toMatch(/inside the STL folder/);
  });

  it('accepts a library folder next to the STL folder whose name starts the same', () => {
    const stlFolder = stl();
    expect(check({ stlFolder, libraryFolder: join(root, 'stls-library') }).errors).toEqual({});
  });

  it('refuses a library folder that is a file or holds other files', () => {
    const stlFolder = stl();
    writeFileSync(join(root, 'file'), '');
    expect(check({ stlFolder, libraryFolder: join(root, 'file') }).errors.libraryFolder).toMatch(/is a file/);
    mkdirSync(join(root, 'documents'));
    writeFileSync(join(root, 'documents', 'taxes.pdf'), '');
    expect(check({ stlFolder, libraryFolder: join(root, 'documents') }).errors.libraryFolder).toMatch(/holds other files/);
  });

  it('accepts an empty library folder or an existing library', () => {
    const stlFolder = stl();
    mkdirSync(join(root, 'empty'));
    writeFileSync(join(root, 'empty', '.DS_Store'), '');
    expect(check({ stlFolder, libraryFolder: join(root, 'empty') }).errors).toEqual({});
    mkdirSync(join(root, 'old'));
    writeFileSync(join(root, 'old', 'catalog.json'), '{}');
    expect(check({ stlFolder, libraryFolder: join(root, 'old') }).errors).toEqual({});
  });
});

describe('saveSettings', () => {
  it('writes the folders and keeps the other settings', () => {
    write({ port: 9000, stlFolder: '/old' });
    saveSettings({ stlFolder: '/new/stls', libraryFolder: '/new/library' }, path);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ port: 9000, stlFolder: '/new/stls', libraryFolder: '/new/library' });
  });

  it('replaces a file that is not valid JSON or not an object', () => {
    for (const text of ['{', '[1]', 'null']) {
      write(text);
      saveSettings({ stlFolder: '/stls', libraryFolder: '/library' }, path);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ stlFolder: '/stls', libraryFolder: '/library' });
    }
  });

  it('creates the file when there is none', () => {
    saveSettings({ stlFolder: '/stls', libraryFolder: '/library' }, path);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ stlFolder: '/stls', libraryFolder: '/library' });
  });
});
