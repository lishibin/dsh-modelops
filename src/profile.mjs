import { mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { json, ensureDir, saveNew } from './util.mjs'

// Opt-in, standalone profile. Never replace the user's DSH_HOME, global config,
// existing CLI aliases, authorization defaults or provider settings.
export function createProfile(path) {
  const home = resolve(path)
  ensureDir(dirname(home))
  mkdirSync(home, { mode: 0o700 })
  const dir = join(home, 'profiles', 'modelops')
  const spec = {
    name: 'dsh-profile-modelops',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }
  saveNew(join(dir, 'package.json'), json(spec))
  saveNew(join(dir, 'cordis.yml'), '[]\n')
  const patch = ['plugin', 'app']
    .map(
      (file) =>
        '    - id: modelops-' +
        file +
        '\n      name: ' +
        JSON.stringify(new URL('./' + file + '.mjs', import.meta.url).href),
    )
    .join('\n')
  const disabled = [
    'hmr',
    'session-title-llm',
    'tool-subagent',
    'tool-subagent-fork',
    'tool-subagent-control',
    'tool-agent-team',
    'tool-workflow',
  ]
    .map((id) => '- id: ' + id + '\n  disabled: true\n')
    .join('')
  saveNew(join(dir, 'cordis.patch.yml'), disabled + '- insert:\n' + patch + '\n')
  return {
    home,
    profile: 'modelops',
    source: 'local-files',
    message: 'Use this directory as DSH_HOME for dsh modelops.',
  }
}
