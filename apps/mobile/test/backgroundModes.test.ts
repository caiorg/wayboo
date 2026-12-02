import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const expoCli = createRequire(import.meta.url).resolve('expo/bin/cli');

describe('UIBackgroundModes do iOS', () => {
  // Mesma saída de `bunx expo config --type introspect`: aplica os plugins, inclusive
  // os que o Expo aplica sozinho, como o do expo-task-manager.
  it('tem só os modos que o app usa, sem fetch', () => {
    const output = execFileSync(process.execPath, [expoCli, 'config', '--type', 'introspect', '--json'], {
      cwd: projectRoot,
      encoding: 'utf8',
    });
    const config = JSON.parse(output) as { ios: { infoPlist: { UIBackgroundModes?: string[] } } };
    expect(config.ios.infoPlist.UIBackgroundModes?.toSorted()).toEqual(['audio', 'location']);
  }, 60_000);
});
