import { executeHost } from './commands.mjs'

export const name = 'modelops-app'
export const inject = ['cmdlineArgs', 'modelOps']

export function apply(ctx) {
  const exit = ctx.get('appExit')
  if (!exit) throw new Error('ModelOps requires the DSH CLI launcher')
  const args = [...ctx.cmdlineArgs.get()]
  void Promise.resolve(ctx.get('loader')?.await()).then(
    async () => exit(await executeHost(ctx, args)),
    () => {
      process.stderr.write('dsh-modelops: Profile did not finish loading\n')
      exit(1)
    },
  )
}
