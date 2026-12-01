import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deploy, siteDirFromArgs } from './deploy.js';

let root;
let buildDir;
let siteDir;

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dblocks-deploy-'));
  buildDir = join(root, 'build');
  siteDir = join(root, 'site');
  write(join(buildDir, 'index.html'), 'new page');
  write(join(buildDir, 'assets', 'app-new.js'), 'new');
  mkdirSync(siteDir);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('deploy', () => {
  it('writes the page as catalog.html and never touches index.html', () => {
    write(join(siteDir, 'index.html'), 'hand made');
    deploy(buildDir, siteDir);
    expect(readFileSync(join(siteDir, 'index.html'), 'utf8')).toBe('hand made');
    expect(readFileSync(join(siteDir, 'catalog.html'), 'utf8')).toBe('new page');
  });

  it('does not create index.html when the site has none', () => {
    deploy(buildDir, siteDir);
    expect(existsSync(join(siteDir, 'index.html'))).toBe(false);
  });

  it('replaces an earlier catalog.html', () => {
    write(join(siteDir, 'catalog.html'), 'old page');
    deploy(buildDir, siteDir);
    expect(readFileSync(join(siteDir, 'catalog.html'), 'utf8')).toBe('new page');
  });

  it('removes old build assets and leaves other site files alone', () => {
    write(join(siteDir, 'assets', 'app-old.js'), 'old');
    write(join(siteDir, 'library', 'catalog.json'), '{}');
    write(join(siteDir, 'Grid 3X3.stl'), 'stl');
    deploy(buildDir, siteDir);
    expect(existsSync(join(siteDir, 'assets', 'app-old.js'))).toBe(false);
    expect(readFileSync(join(siteDir, 'assets', 'app-new.js'), 'utf8')).toBe('new');
    expect(existsSync(join(siteDir, 'library', 'catalog.json'))).toBe(true);
    expect(existsSync(join(siteDir, 'Grid 3X3.stl'))).toBe(true);
  });

  it('fails without a build', () => {
    rmSync(join(buildDir, 'index.html'));
    expect(() => deploy(buildDir, siteDir)).toThrow(/No build found/);
  });

  it('fails when the site folder is missing', () => {
    expect(() => deploy(buildDir, join(root, 'not-mounted'))).toThrow(/Site folder not found/);
  });
});

describe('siteDirFromArgs', () => {
  it('uses --site first', () => {
    expect(siteDirFromArgs(['--site', '/srv/site'], { deployFolder: '/other' })).toBe('/srv/site');
  });

  it('uses deployFolder from the config when there is no --site', () => {
    expect(siteDirFromArgs([], { deployFolder: '/srv/site' })).toBe('/srv/site');
  });

  it('says what to do when neither is given', () => {
    expect(() => siteDirFromArgs([], { deployFolder: null })).toThrow(/--site/);
    expect(() => siteDirFromArgs(['--site'], { deployFolder: null })).toThrow(/deployFolder/);
  });
});
