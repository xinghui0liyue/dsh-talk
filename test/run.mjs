#!/usr/bin/env node
/**
 * dsh-talk 单元测试（纯 node，不依赖 DSH 运行时）：node test/run.mjs
 * 覆盖：配置层、renderBatch 各状态、readLogTail、fmtDur、pickFish、findAgent。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderBatch } from '../src/extend/task-notify.mjs'
import { readLogTail } from '../src/common/logtail.mjs'
import { fmtDur, pickFish, findAgent, activateAgent, idOf, titleOf } from '../src/common/agent.mjs'
import { resolveConfig } from '../src/config/config.mjs'
import { clampDelay, buildRestartArgs, DEFAULT_RESTART_SCRIPT, DEFAULT_RESTART_LAUNCHER, DEFAULT_RESTART_PAPER, resolvePaper, writeRestartTarget, takeRestartTarget, detectDshExe } from '../src/extend/restart.mjs'
import { resolveRunnerNode, startLongTask } from '../src/extend/notify-run.mjs'
import { parseParams, renderArgs, saveRestartParams, takeRestartParams } from '../src/common/start-params.mjs'

let pass = 0
let fail = 0
function ok(cond, name, extra) {
  if (cond) pass += 1
  else {
    fail += 1
    console.log('[FAIL] ' + name + (extra ? ' :: ' + extra : ''))
  }
}

// ---- 配置层 ----
{
  const env = { DSH_HOME: 'H:\\h' }
  const c0 = resolveConfig({}, env)
  ok(c0.fishesFile === 'H:\\h\\fishes.json', 'config default fishesFile')
  ok(c0.resume.delayMs === 12000 && c0.resume.tries === 3 && c0.resume.file.replace(/\\/g, '/') === 'H:/h/dsh-talk/resume.md' && c0.resume.target === '', 'config resume defaults')
  ok(Array.isArray(c0.startScripts) && c0.startScripts.length === 0, 'config startScripts default empty')
  ok(c0.taskNotify.pollMs === 1500 && c0.taskNotify.dir === 'H:\\h\\task-notify', 'config taskNotify defaults')
  const c1 = resolveConfig(
    { target: 'session-1', resumeFile: 'R.md', resumeDelayMs: 60000, dir: 'D:\\tn', pollMs: 99999, fishesFile: 'F.json', denySelf: false },
    env,
  )
  ok(c1.resume.target === 'session-1' && c1.resume.file === 'R.md' && c1.resume.delayMs === 60000, 'config flat resume keys')
  ok(c1.taskNotify.dir === 'D:\\tn' && c1.taskNotify.pollMs === 10000, 'config pollMs clamp 10000')
  ok(c1.fishesFile === 'F.json' && c1.denySelf === false, 'config flat fishes/denySelf')
  const c2 = resolveConfig(
    { resume: { file: 'x.md' }, taskNotify: { pollMs: 100 } },
    { DSH_HOME: 'H' },
  )
  ok(c2.resume.file === 'x.md' && c2.taskNotify.dir.replace(/\\/g, '/') === 'H/task-notify' && c2.taskNotify.pollMs === 500, 'config grouped keys + clamp low')
  const c3 = resolveConfig({}, { DSH_HOME: 'H', DSH_FISHES_FILE: 'EF.json', DSH_TALK_RESUME_FILE: 'env.md' })
  ok(c3.fishesFile.replace(/\\/g, '/') === 'H/fishes.json' && c3.resume.file.replace(/\\/g, '/') === 'H/dsh-talk/resume.md', 'config env vars ignored')

  ok(c0.nodePath === '', 'config nodePath default empty')
  ok(c0.restart.exe === '' && c0.restart.script === '' && c0.restart.configFile === '' && c0.restart.resumeTargetFile.replace(/\\/g, '/') === 'H:/h/dsh-talk/resume-target.json', 'config restart defaults empty')
  ok(c0.restart.delaySec === 75 && c0.restart.force === true, 'config restart delay/force defaults')
  const c4 = resolveConfig({ restart: { exe: 'E:\\DSH NEXT.exe', delaySec: 3, force: false, resumeTargetFile: 'T.json' }, nodePath: 'N' }, env)
  ok(c4.restart.exe === 'E:\\DSH NEXT.exe' && c4.restart.delaySec === 10 && c4.restart.force === false && c4.restart.resumeTargetFile === 'T.json' && c4.nodePath === 'N', 'config restart grouped + clamp + force false')
  const c5 = resolveConfig({}, { DSH_HOME: 'H', DSH_NEXT_EXE: 'X.exe', DSH_TALK_RESTART_FORCE: 'false', DSH_TALK_RESTART_DELAY_SEC: '120', DSH_TALK_NODE: 'np', DSH_TALK_RESTART_TARGET_FILE: 'E_T.json' })
  ok(c5.restart.exe === '' && c5.restart.force === true && c5.restart.delaySec === 75 && c5.restart.resumeTargetFile.replace(/\\/g, '/') === 'H/dsh-talk/resume-target.json' && c5.nodePath === '', 'config restart env vars ignored')
  const c6 = resolveConfig({ restartDelaySec: 60, restartScript: 's.ps1', restartResumeTargetFile: 'T2.json' }, env)
  ok(c6.restart.delaySec === 60 && c6.restart.script === 's.ps1' && c6.restart.resumeTargetFile === 'T2.json', 'config restart flat keys')
  ok(c6.restart.allowedSession === undefined, 'config restart allowedSession removed')
  ok(c0.restart.paramsFile.replace(/\\/g, '/') === 'H:/h/dsh-talk/restart-params.json', 'config restart paramsFile default')
  const c7 = resolveConfig(
    { restart: { paramsFile: 'P.json' }, startScripts: [{ name: 'a', command: 'X.exe', args: ['--level', '{level}', '--tag={tag}'], defaults: { level: '1' } }, { command: '' }, { command: 'Y.exe' }] },
    env,
  )
  ok(c7.restart.paramsFile === 'P.json', 'config restart paramsFile override')
  ok(c7.startScripts.length === 2 && c7.startScripts[0].name === 'a' && c7.startScripts[0].defaults.level === '1', 'config startScripts normalize')
  ok(c7.startScripts[1].name === 'script2' && c7.startScripts[1].args.length === 0 && c7.startScripts[1].command === 'Y.exe', 'config startScripts default name')
  const c8 = resolveConfig({ startScripts: [{ command: 'Z.exe' }], stallNode: 'N.exe', stallScript: 'S.mjs' }, env)
  ok(c8.startScripts.length === 1 && c8.startScripts[0].command === 'Z.exe', 'config startScripts wins over legacy keys')
  const c9 = resolveConfig({ stallNode: 'N.exe', stallScript: 'S.mjs', napcatSupervisor: 'P.ps1' }, env)
  ok(c9.startScripts.length === 0, 'config legacy stall/napcat keys removed (ignored)')
}

// ---- start-params.mjs（参数解析 / 占位符渲染 / 一次性文件）----
{
  ok(JSON.stringify(parseParams('a=1,b=2')) === '{"a":"1","b":"2"}', 'parseParams k=v')
  ok(JSON.stringify(parseParams('a=1;b=x')) === '{"a":"1","b":"x"}', 'parseParams semicolon')
  ok(JSON.stringify(parseParams('{"a":"1","b":2}')) === '{"a":"1","b":"2"}', 'parseParams json')
  ok(JSON.stringify(parseParams({ a: 1, b: 'y', c: null })) === '{"a":"1","b":"y"}', 'parseParams object')
  ok(Object.keys(parseParams('')).length === 0 && Object.keys(parseParams(null)).length === 0, 'parseParams empty')
  let perr = ''
  try {
    parseParams('bad')
  } catch (e) {
    perr = e.message
  }
  ok(/写法不对/.test(perr), 'parseParams invalid')
  perr = ''
  try {
    parseParams('{bad')
  } catch (e) {
    perr = e.message
  }
  ok(/不是合法 JSON/.test(perr), 'parseParams bad json')

  ok(renderArgs(['{参数1}', '-aasdf', '{参数2}'], { 参数1: 'a', 参数2: 'b' }).join(' ') === 'a -aasdf b', 'renderArgs placeholders')
  ok(renderArgs(['script.mjs', '--parent', '{parent}', '{missing}'], { parent: '123' }).join(' ') === 'script.mjs --parent 123', 'renderArgs drops missing whole arg')
  ok(renderArgs(['--level={level}', 'plain'], {}).join(' ') === '--level= plain', 'renderArgs inline missing -> empty')
  ok(renderArgs('single-{x}', { x: 'v' }).join(' ') === 'single-v', 'renderArgs single string')
  ok(renderArgs(undefined, {}).length === 0, 'renderArgs empty template')

  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshtalk-params-'))
  const pf = path.join(pdir, 'sub', 'restart-params.json')
  saveRestartParams(pf, { a: '1' })
  const t1 = takeRestartParams(pf)
  ok(t1.a === '1' && !fs.existsSync(pf), 'restart params one-shot (read + delete)')
  ok(Object.keys(takeRestartParams(pf)).length === 0, 'takeRestartParams missing -> {}')
  saveRestartParams(pf, {})
  ok(fs.existsSync(pf) && Object.keys(takeRestartParams(pf)).length === 0, 'saveRestartParams empty overrides old')
  fs.rmSync(pdir, { recursive: true, force: true })
}

// ---- restart.mjs ----
{
  ok(clampDelay(5) === 10 && clampDelay(100) === 100 && clampDelay(undefined) === 75, 'clampDelay')
  const a = buildRestartArgs({ exe: 'E:\\DSH NEXT.exe' }, { delaySec: 75 })
  ok(a.args.join('|').includes('-File|' + DEFAULT_RESTART_SCRIPT) && a.args.includes('-Exe') && a.args.includes('-Force') && a.args.includes('75'), 'buildRestartArgs default')
  const b = buildRestartArgs({ exe: 'X.exe', force: false, configFile: 'C.json' }, { delaySec: 5, force: false })
  ok(b.delaySec === 10 && !b.args.includes('-Force') && b.args.includes('-Config') && b.args.includes('C.json'), 'buildRestartArgs no force + configFile')
  ok(buildRestartArgs({ script: 'custom.ps1' }, {}).script === 'custom.ps1', 'buildRestartArgs custom script')
  ok(buildRestartArgs({}, {}).args.join('|').endsWith('restart-dsh.ps1|-Delay|75|-Force'), 'buildRestartArgs no exe defaults force')
  ok(detectDshExe('E:\\DSH NEXT\\DSH NEXT.exe') === 'E:\\DSH NEXT\\DSH NEXT.exe', 'detectDshExe DSH exe')
  ok(resolvePaper(undefined) === DEFAULT_RESTART_PAPER && resolvePaper('') === DEFAULT_RESTART_PAPER && resolvePaper('  ') === DEFAULT_RESTART_PAPER, 'resolvePaper default')
  ok(resolvePaper('我的纸条') === '我的纸条', 'resolvePaper custom')
  ok(fs.existsSync(DEFAULT_RESTART_LAUNCHER), 'restart-wmi launcher exists')
  ok(detectDshExe('C:\\nodejs\\node.exe') === '' && detectDshExe('C:\\x\\node.exe') === '' && detectDshExe('/usr/bin/node') === '', 'detectDshExe node/other')
  const de = buildRestartArgs({}, { defaultExe: 'E:\\DSH NEXT\\DSH NEXT.exe' })
  ok(de.exe === 'E:\\DSH NEXT\\DSH NEXT.exe' && de.args.includes('-Exe'), 'buildRestartArgs defaultExe fallback')
  ok(buildRestartArgs({ exe: 'Cfg.exe' }, { defaultExe: 'E:\\DSH NEXT\\DSH NEXT.exe' }).exe === 'Cfg.exe', 'buildRestartArgs configured exe wins')

  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshtalk-target-'))
  const tf = path.join(tdir, 'sub', 'resume-target.json')
  ok(writeRestartTarget(tf, 'session-abc') === tf && fs.existsSync(tf), 'writeRestartTarget writes')
  ok(takeRestartTarget(tf) === 'session-abc' && !fs.existsSync(tf), 'takeRestartTarget one-shot read + delete')
  ok(takeRestartTarget(tf) === '', 'takeRestartTarget missing -> empty')
  ok(writeRestartTarget(tf, '') === '' && !fs.existsSync(tf), 'writeRestartTarget empty -> none')
  writeRestartTarget(tf, 'session-old')
  writeRestartTarget(tf, '')
  ok(takeRestartTarget(tf) === '' && !fs.existsSync(tf), 'writeRestartTarget empty clears old')
  fs.writeFileSync(tf, 'session-raw', 'utf8')
  ok(takeRestartTarget(tf) === 'session-raw' && !fs.existsSync(tf), 'takeRestartTarget plain text')
  fs.rmSync(tdir, { recursive: true, force: true })
}

// ---- resolveRunnerNode / startLongTask 参数校验 ----
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dshtalk-node-'))
  const fakeNode = path.join(tmp, 'node.exe')
  fs.writeFileSync(fakeNode, '', 'utf8')
  ok(resolveRunnerNode('', { DSH_HOME: 'Z:\\none' }, fakeNode) === fakeNode, 'resolveRunnerNode node execPath')
  const cand = path.join(tmp, 'dsh-runtimes', 'dsh-next-primary-runtime', 'dependencies', 'node', 'bin')
  fs.mkdirSync(cand, { recursive: true })
  fs.writeFileSync(path.join(cand, 'node.exe'), '', 'utf8')
  ok(resolveRunnerNode('', { DSH_HOME: tmp }, 'C:\\x\\DSH NEXT.exe') === path.join(cand, 'node.exe'), 'resolveRunnerNode DSH runtime candidate')
  ok(resolveRunnerNode('', { DSH_HOME: 'Z:\\none' }, 'C:\\x\\DSH NEXT.exe') === '', 'resolveRunnerNode none')
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'dshtalk-path-'))
  fs.writeFileSync(path.join(pd, 'node.exe'), '', 'utf8')
  ok(resolveRunnerNode('', { DSH_HOME: 'Z:\\none', PATH: 'C:\\nope' + path.delimiter + pd }, 'C:\\x\\DSH NEXT.exe') === path.join(pd, 'node.exe'), 'resolveRunnerNode PATH fallback')
  fs.rmSync(pd, { recursive: true, force: true })
  ok(resolveRunnerNode(path.join(cand, 'node.exe'), { DSH_HOME: 'Z:\\none' }, 'C:\\x\\DSH NEXT.exe') === path.join(cand, 'node.exe'), 'resolveRunnerNode configured')

  let err = ''
  try {
    startLongTask({ session: '', cmd: ['node'] }, { config: { taskNotify: { dir: tmp } } })
  } catch (e) {
    err = e.message
  }
  ok(/缺少目标会话/.test(err), 'startLongTask requires session')
  err = ''
  try {
    startLongTask({ session: 's1', cmd: [] }, { config: { taskNotify: { dir: tmp } } })
  } catch (e) {
    err = e.message
  }
  ok(/缺少命令/.test(err), 'startLongTask requires cmd')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---- fmtDur ----
ok(fmtDur(45000) === '45 秒', 'fmtDur 45s')
ok(fmtDur(300000) === '5 分', 'fmtDur 5m')
ok(fmtDur(534000) === '8 分 54 秒', 'fmtDur 8m54s')
ok(fmtDur(-1) === '?', 'fmtDur invalid')

// ---- pickFish ----
{
  const parsed = { generation: 3, fishes: { core: { session: 'session-a', name: '核心鱼' }, old: { session: 's', status: 'retired' }, empty: { session: '' } } }
  const f = pickFish(parsed, 'core', 'f.json')
  ok(f.id === 'session-a' && f.name === '核心鱼' && f.generation === 3, 'pickFish ok')
  ok(
    (() => {
      try {
        pickFish(parsed, 'nope', 'f.json')
        return false
      } catch (e) {
        return /没有「nope」/.test(e.message)
      }
    })(),
    'pickFish missing role',
  )
  ok(
    (() => {
      try {
        pickFish(parsed, 'old', 'f.json')
        return false
      } catch (e) {
        return /retired/.test(e.message)
      }
    })(),
    'pickFish retired',
  )
  ok(
    (() => {
      try {
        pickFish(parsed, 'empty', 'f.json')
        return false
      } catch (e) {
        return /session 为空/.test(e.message)
      }
    })(),
    'pickFish empty session',
  )
}

// ---- findAgent ----
{
  const a = { id: 'session-aaa', session: { id: 'session-aaa', header: { title: '主管一切全能鱼04' } }, status: 'running' }
  const b = { id: 'session-bbb', session: { id: 'session-bbb', header: { name: '核心鱼' } }, status: 'idle' }
  const ctx = { agents: { get: () => undefined, list: () => [a, b] } }
  ok(idOf(a) === 'session-aaa', 'idOf')
  ok(titleOf(ctx, a) === '主管一切全能鱼04' && titleOf(ctx, b) === '核心鱼', 'titleOf')
  ok(findAgent(ctx, 'aaa') === a, 'findAgent id includes')
  ok(findAgent(ctx, 'session-aaa') === a, 'findAgent full id')
  ok(findAgent(ctx, '核心鱼') === b, 'findAgent title')
  ok(findAgent(ctx, 'zzz') === undefined, 'findAgent none')
}

// ---- activateAgent ----
{
  const cold = { id: 'session-ccc', session: { id: 'session-ccc' }, status: 'idle' }
  const calls = []
  const ctx = {
    get: (name) => (name === 'sessionController'
      ? {
          resolveAgent: async (id) => {
            calls.push(id)
            return id === 'session-ccc' ? { agent: cold } : { error: { code: 'session/not-found' } }
          },
        }
      : undefined),
  }
  const r1 = await activateAgent(ctx, 'session-ccc')
  ok(r1.agent === cold && r1.id === 'session-ccc' && calls.length === 1, 'activateAgent full id', JSON.stringify(r1))
  calls.length = 0
  const r2 = await activateAgent(ctx, 'ccc')
  ok(r2.agent === cold && r2.id === 'session-ccc' && calls.length === 2 && calls[1] === 'session-ccc', 'activateAgent bare id tries session- prefix', JSON.stringify(calls))
  const r3 = await activateAgent(ctx, 'zzz')
  ok(r3.agent === undefined && /not-found/.test(r3.reason), 'activateAgent missing -> reason', JSON.stringify(r3))
  const r4 = await activateAgent({ get: () => undefined }, 'session-ccc')
  ok(r4.agent === undefined && /sessionController/.test(r4.reason), 'activateAgent no service')
  const r5 = await activateAgent(ctx, '  ')
  ok(r5.agent === undefined, 'activateAgent empty want')
}

// ---- readLogTail ----
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshtalk-test-'))
  const f = path.join(dir, 'a.log')
  const lines = []
  for (let i = 1; i <= 40; i += 1) lines.push('line ' + i)
  fs.writeFileSync(f, lines.join('\n') + '\n', 'utf8')
  const tl = readLogTail(f).split('\n')
  ok(tl.length === 15 && tl[0] === 'line 26' && tl[14] === 'line 40', 'readLogTail last 15 lines', JSON.stringify(tl.slice(0, 2)))
  fs.writeFileSync(f, 'x'.repeat(3000), 'utf8')
  const tail2 = readLogTail(f)
  ok(tail2.length <= 1201 && tail2.startsWith('…'), 'readLogTail maxChars')
  ok(readLogTail(path.join(dir, 'missing.log')) === '', 'readLogTail missing -> empty')
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---- renderBatch ----
{
  const okItem = { id: 't-1', label: '配音', status: 'ok', exitCode: 0, durationMs: 20000, log: 'L.log', note: '下一步 build' }
  const t1 = renderBatch([okItem])
  ok(t1.startsWith('[任务完成] 1 个后台任务已结束'), 'render ok header')
  ok(t1.includes('配音（id=t-1）成功，退出码 0，耗时 20 秒'), 'render ok item line')
  ok(t1.includes('   备注：下一步 build') && !t1.includes('日志尾'), 'render ok note')

  const badItem = {
    id: 't-2',
    label: '渲染',
    status: 'failed',
    exitCode: 1,
    durationMs: 4000,
    log: 'L2.log',
    note: '下一步 compose',
    reason: 'x',
    command: ['node', 'render.mjs'],
    logTail: 'Error: missing ffmpeg\nat line 2',
  }
  const t2 = renderBatch([badItem])
  ok(t2.startsWith('[任务结束] 1 个后台任务已结束，其中 1 个未成功'), 'render bad header')
  ok(t2.includes('   命令：node render.mjs'), 'render bad command')
  ok(t2.includes('   原因：x'), 'render bad reason')
  ok(t2.includes('   日志尾：\n      Error: missing ffmpeg\n      at line 2'), 'render bad logTail')
  ok(t2.includes('   备注（启动时）：下一步 compose'), 'render bad note label')

  const t3 = renderBatch([okItem, { ...badItem, status: 'timeout', reason: null }, { ...badItem, id: 't-3', status: 'interrupted' }])
  ok(t3.startsWith('[任务结束] 3 个后台任务已结束，其中 2 个未成功'), 'render mixed header')
  ok(t3.includes('（id=t-2）超时'), 'render timeout label')
  ok(t3.includes('（id=t-3）中断'), 'render interrupted label')

  const t4 = renderBatch([{ id: 't-4', label: '旧', status: 'failed', exitCode: 1, log: 'L4.log' }])
  ok(t4.startsWith('[任务结束]') && !t4.includes('命令：') && !t4.includes('日志尾：'), 'render legacy notification without command/logTail')
}

console.log((fail === 0 ? 'ALL PASS ' : 'FAILED ') + pass + '/' + (pass + fail))
process.exit(fail === 0 ? 0 : 1)
