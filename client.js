window.__ModuleLoader__.load({
  id: '@local/agent-hub',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const NS = 'agent-hub'
    const API = {
      state: '/agent-hub/state',
      runDetail: '/agent-hub/run-detail',
      run: '/agent-hub/run',
      refresh: '/agent-hub/refresh',
      cancel: '/agent-hub/cancel',
      board: '/agent-hub/board',
      probe: '/agent-hub/probe',
      pipeline: '/agent-hub/pipeline',
      pipelineStatus: '/agent-hub/pipeline-status',
      pipelineCancel: '/agent-hub/pipeline-cancel',
      missions: '/agent-hub/missions',
      mission: '/agent-hub/mission',
      memory: '/agent-hub/memory',
      models: '/agent-hub/models',
      setModel: '/agent-hub/set-model',
      usage: '/agent-hub/usage',
    }

    const DICT = {
      en: {
        'panel.title': 'Agent Hub',
        'panel.subtitle': 'Local agents on this computer, one control panel.',
        'panel.refresh': 'Refresh',
        'panel.refreshing': 'Refreshing…',
        'panel.error': 'Cannot reach the plugin host',
        'panel.agents': 'Agents',
        'panel.agents.empty': 'No agent detected yet. Use Refresh, or add one in the bundle config.',
        'panel.runs': 'Recent runs',
        'panel.runs.empty': 'Nothing has been delegated yet.',
        'panel.board': 'Shared task board',
        'panel.board.empty': 'The board is empty. Add a task so every agent can see it.',
        'panel.board.path': 'Board file',
        'panel.board.add': 'Add task',
        'panel.board.title': 'Task title',
        'panel.board.owner': 'Owner',
        'panel.pipeline': 'One-click pipeline',
        'panel.pipeline.placeholder': 'Goal — the brain emits a JSON plan, then routed steps run in parallel and get verified',
        'panel.pipeline.run': 'Run pipeline',
        'panel.pipeline.running': 'Pipeline running…',
        'panel.pipeline.plan': 'Plan',
        'panel.pipeline.steps': 'Steps',
        'panel.pipeline.review': 'Brain review',
        'panel.pipeline.failed': 'Pipeline failed',
        'panel.pipeline.empty': 'No executable steps in the plan.',
        'panel.pipeline.hand': 'Hand',
        'panel.pipeline.auto': 'auto',
        'panel.pipeline.maxsteps': 'Max steps',
        'panel.pipeline.reviewFlag': 'review',
        'panel.pipeline.worktree': 'worktree',
        'panel.pipeline.planReview': 'plan review',
        'panel.pipeline.diffReview': 'diff review',
        'panel.pipeline.async': 'background',
        'panel.pipeline.asyncRunning': 'Pipeline running',
        'panel.pipeline.cancel': 'Cancel',
        'panel.pipeline.revised': 'revised',
        'panel.run.retry': 'Retry',
        'panel.status.todo': 'Todo',
        'panel.status.doing': 'Doing',
        'panel.status.done': 'Done',
        'panel.status.blocked': 'Blocked',
        'panel.agent.ready': 'ready',
        'panel.agent.missing': 'not found',
        'panel.agent.running': 'running',
        'panel.agent.run': 'Run',
        'panel.agent.probe': 'Check',
        'panel.agent.prompt': 'One-shot prompt',
        'panel.agent.prompt.placeholder': 'Describe a self-contained task for this agent…',
        'panel.agent.send': 'Send',
        'panel.agent.cancel': 'Cancel',
        'panel.role.brain': 'BRAIN',
        'panel.role.hand': 'HANDS',
        'panel.role.both': 'BRAIN+HANDS',
        'panel.role.general': 'general',
        'panel.model': 'Model',
        'panel.model.default': 'default',
        'panel.quota.chatgpt': 'ChatGPT subscription quota',
        'panel.quota.openai-api': 'OpenAI API credits',
        'panel.quota.kimi': 'Kimi quota',
        'panel.quota.free-tier': 'free / promo credits',
        'panel.quota.metered': 'metered per run',
        'panel.quota.local': 'local, no cost',
        'panel.quota.unknown': 'quota unknown',
        'panel.usage': 'Usage summary',
        'panel.usage.today': 'Today',
        'panel.usage.7': 'Last 7 days',
        'panel.usage.30': 'Last 30 days',
        'panel.usage.refresh': 'Refresh',
        'panel.usage.loading': 'Collecting…',
        'panel.usage.empty': 'No usage in this period.',
        'panel.usage.calls': 'calls',
        'panel.usage.cost': 'cost',
        'panel.usage.total': 'Total',
        'panel.usage.in': 'in',
        'panel.usage.out': 'out',
        'panel.usage.reasoning': 'reasoning',
        'panel.usage.cached': 'cached',
        'panel.usage.pluginRuns': 'plugin runs',
        'panel.handoff': 'DeepSeek Harness is the body: BRAIN agents (Codex, Kimi) think and plan, HANDS agents (OpenCode, WorkBuddy) execute the simple steps, and the shared task board carries context between them.',
        'panel.run.now': 'running',
        'panel.run.done': 'done',
        'panel.run.error': 'failed',
        'panel.run.timeout': 'timed out',
        'panel.run.cancelled': 'cancelled',
        'panel.run.free': 'free',
        'panel.run.cost': 'cost',
        'panel.run.tokensUnknown': 'tokens n/a',
        'panel.time.just': 'just now',
        'panel.time.min': 'min ago',
        'panel.none': '—',
      },
      zh: {
        'panel.title': '智能体联动中心',
        'panel.subtitle': '本机 agent 的总控面板。',
        'panel.refresh': '刷新',
        'panel.refreshing': '刷新中…',
        'panel.error': '连不上插件宿主',
        'panel.agents': '智能体',
        'panel.agents.empty': '还没有检测到 agent。点刷新，或在插件配置里手动登记。',
        'panel.runs': '最近的派活',
        'panel.runs.empty': '还没有派过任务。',
        'panel.board': '共享任务板',
        'panel.board.empty': '任务板是空的。加一条，所有 agent 都能看到。',
        'panel.board.path': '任务板文件',
        'panel.board.add': '添加任务',
        'panel.board.title': '任务标题',
        'panel.board.owner': '负责方',
        'panel.pipeline': '一键流水线',
        'panel.pipeline.placeholder': '输入目标：大脑出 JSON 计划，自动路由、并行执行并逐项验收',
        'panel.pipeline.run': '运行流水线',
        'panel.pipeline.running': '流水线运行中…',
        'panel.pipeline.plan': '计划',
        'panel.pipeline.steps': '执行步骤',
        'panel.pipeline.review': '大脑复核',
        'panel.pipeline.failed': '流水线失败',
        'panel.pipeline.empty': '计划里没有可执行步骤。',
        'panel.pipeline.hand': '执行手',
        'panel.pipeline.auto': '自动',
        'panel.pipeline.maxsteps': '最多步数',
        'panel.pipeline.reviewFlag': '复核',
        'panel.pipeline.worktree': '隔离',
        'panel.pipeline.planReview': '计划评审',
        'panel.pipeline.diffReview': 'Diff 评审',
        'panel.pipeline.async': '后台',
        'panel.pipeline.asyncRunning': '后台运行中',
        'panel.pipeline.cancel': '取消',
        'panel.pipeline.revised': '已修订',
        'panel.run.retry': '重跑',
        'panel.status.todo': '待办',
        'panel.status.doing': '进行中',
        'panel.status.done': '已完成',
        'panel.status.blocked': '受阻',
        'panel.agent.ready': '就绪',
        'panel.agent.missing': '未找到',
        'panel.agent.running': '运行中',
        'panel.agent.run': '派活',
        'panel.agent.probe': '检测',
        'panel.agent.prompt': '一次性任务',
        'panel.agent.prompt.placeholder': '给这个 agent 一段自包含的任务描述…',
        'panel.agent.send': '执行',
        'panel.agent.cancel': '取消',
        'panel.role.brain': '大脑',
        'panel.role.hand': '手脚',
        'panel.role.both': '脑+手',
        'panel.role.general': '通用',
        'panel.model': '模型',
        'panel.model.default': '默认',
        'panel.quota.chatgpt': 'ChatGPT 订阅额度',
        'panel.quota.openai-api': 'OpenAI API 余额',
        'panel.quota.kimi': 'Kimi 额度',
        'panel.quota.free-tier': '免费/活动额度',
        'panel.quota.metered': '按量计费',
        'panel.quota.local': '本地免费',
        'panel.quota.unknown': '额度未知',
        'panel.usage': '用量汇总',
        'panel.usage.today': '今日',
        'panel.usage.7': '近 7 天',
        'panel.usage.30': '近 30 天',
        'panel.usage.refresh': '刷新',
        'panel.usage.loading': '统计中…',
        'panel.usage.empty': '这个时间段还没有用量。',
        'panel.usage.calls': '次调用',
        'panel.usage.cost': '费用',
        'panel.usage.total': '合计',
        'panel.usage.in': '输入',
        'panel.usage.out': '输出',
        'panel.usage.reasoning': '思考',
        'panel.usage.cached': '缓存',
        'panel.usage.pluginRuns': '本插件运次',
        'panel.handoff': 'DSH 是身体：大脑（Codex、Kimi）负责思考与规划，手脚（OpenCode、WorkBuddy）负责执行简单繁琐的步骤，共享任务板在它们之间传递上下文。',
        'panel.run.now': '运行中',
        'panel.run.done': '完成',
        'panel.run.error': '失败',
        'panel.run.timeout': '超时',
        'panel.run.cancelled': '已取消',
        'panel.run.free': '免费',
        'panel.run.cost': '费用',
        'panel.run.tokensUnknown': '用量未统计',
        'panel.time.just': '刚刚',
        'panel.time.min': '分钟前',
        'panel.none': '—',
      },
    }

    const CSS = `
.ah-page { height: 100%; overflow: auto; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
.ah-inner { max-width: 1080px; margin: 0 auto; padding: 28px 32px 56px; }
.ah-head { display: flex; align-items: flex-start; gap: 16px; justify-content: space-between; margin-bottom: 22px; }
.ah-title { font-size: 21px; font-weight: 600; letter-spacing: -0.01em; margin: 0 0 4px; }
.ah-sub { font-size: 12.5px; color: var(--dsw-alias-label-secondary); margin: 0; }
.ah-head-actions { display: flex; gap: 8px; align-items: center; flex: none; }
.ah-btn { font: inherit; font-size: 12.5px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; padding: 5px 12px; cursor: pointer; }
.ah-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l2); }
.ah-btn:disabled { opacity: .5; cursor: default; }
.ah-btn.primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }
.ah-btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
.ah-btn.small { padding: 3px 9px; font-size: 12px; }
.ah-btn.danger { color: var(--dsw-alias-state-error-primary); }
.ah-section { margin-top: 26px; }
.ah-section-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 10px; }
.ah-section-collapsible > summary { cursor: pointer; list-style: none; }
.ah-section-collapsible > summary::-webkit-details-marker { display: none; }
.ah-section-collapsible > summary::before { content: '▸'; font-size: 10px; color: var(--dsw-alias-label-secondary); }
.ah-section-collapsible[open] > summary::before { content: '▾'; }
.ah-section-title { font-size: 13px; font-weight: 600; margin: 0; }
.ah-section-note { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.ah-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(252px, 1fr)); gap: 12px; }
.ah-group { margin-bottom: 16px; }
.ah-group:last-child { margin-bottom: 0; }
.ah-group-title { font-size: 10.5px; letter-spacing: .08em; color: var(--dsw-alias-label-secondary); margin: 0 0 8px; text-transform: uppercase; }
.ah-card { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  padding: 13px 14px; display: flex; flex-direction: column; gap: 9px; min-width: 0; }
.ah-card-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ah-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--dsw-alias-state-idle-primary); }
.ah-dot.ready { background: var(--dsw-alias-state-success-primary); }
.ah-dot.running { background: var(--dsw-alias-state-warn-primary); animation: ah-pulse 1.1s ease-in-out infinite; }
.ah-dot.missing { background: var(--dsw-alias-state-error-primary); opacity: .75; }
@keyframes ah-pulse { 0%,100% { opacity: 1; } 50% { opacity: .3; } }
.ah-name { font-size: 13.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ah-badge { font-size: 10.5px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px; padding: 1px 7px; flex: none; }
.ah-role { font-size: 10px; letter-spacing: .04em; border-radius: 999px; padding: 1px 7px; flex: none;
  border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.ah-role.brain { color: var(--dsw-alias-brand-primary); border-color: currentColor; }
.ah-role.hands { color: var(--dsw-alias-state-success-primary); border-color: currentColor; }
.ah-path { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.ah-model { font-size: 11px; color: var(--dsw-alias-brand-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; opacity: .85; }
.ah-model-row { display: flex; gap: 8px; align-items: center; }
.ah-model-label { font-size: 10.5px; color: var(--dsw-alias-label-secondary); flex: none; letter-spacing: .05em; }
.ah-model-select { flex: 1; min-width: 0; font-size: 11.5px; padding: 3px 5px; }
.ah-quota { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.ah-usage { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 10px; overflow: hidden; }
.ah-usage-row { display: grid; grid-template-columns: 160px 70px 1fr 90px 120px; gap: 10px; align-items: center;
  padding: 8px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; }
.ah-usage-row:last-child { border-bottom: none; }
.ah-usage-row.head { font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-base); }
.ah-usage-row.total { font-weight: 600; background: var(--dsw-alias-bg-base); }
.ah-usage-agent { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ah-usage-agent .src { font-size: 10px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ah-usage-num { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); }
.ah-usage-cost { font-variant-numeric: tabular-nums; color: var(--dsw-alias-state-success-primary); }
.ah-usage-cost.paid { color: var(--dsw-alias-state-warn-primary); }
.ah-usage-tokens { font-size: 11.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ah-usage-error { padding: 8px 14px; font-size: 11px; color: var(--dsw-alias-state-warn-primary); }
.ah-note { font-size: 11px; color: var(--dsw-alias-state-warn-primary); }
.ah-row { display: flex; gap: 6px; align-items: center; }
.ah-input { font: inherit; font-size: 12.5px; flex: 1; min-width: 0; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; padding: 6px 9px; }
.ah-input:focus { outline: none; border-color: var(--dsw-alias-border-l2); }
.ah-input::placeholder { color: var(--dsw-alias-label-secondary); }
.ah-prompt { display: flex; flex-direction: column; gap: 6px; }
.ah-empty { font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 6px 0; }
.ah-runs { display: flex; flex-direction: column; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; overflow: hidden; }
.ah-run { border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.ah-run:last-child { border-bottom: none; }
.ah-run-head { display: flex; align-items: center; gap: 9px; padding: 9px 12px; cursor: pointer; }
.ah-run-head:hover { background: var(--dsw-alias-bg-layer-2); }
.ah-run-agent { font-weight: 600; font-size: 12.5px; flex: none; }
.ah-run-prompt { color: var(--dsw-alias-label-secondary); font-size: 12px; flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ah-run-time { font-size: 11px; color: var(--dsw-alias-label-secondary); flex: none; }
.ah-run-status { font-size: 11px; flex: none; }
.ah-run-status.done { color: var(--dsw-alias-state-success-primary); }
.ah-run-status.running { color: var(--dsw-alias-state-warn-primary); }
.ah-run-status.cancelled { color: var(--dsw-alias-state-idle-primary); }
.ah-run-status.error, .ah-run-status.timeout { color: var(--dsw-alias-state-error-primary); }
.ah-run-cost { font-size: 11px; flex: none; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.ah-pre { margin: 0; padding: 11px 12px; border-top: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.5; white-space: pre-wrap;
  word-break: break-word; max-height: 260px; overflow: auto; color: var(--dsw-alias-label-primary); }
.ah-board { display: flex; flex-direction: column; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1); }
.ah-task { display: flex; align-items: center; gap: 9px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.ah-task:last-child { border-bottom: none; }
.ah-task-title { flex: 1; min-width: 0; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ah-task-title.done { text-decoration: line-through; opacity: .6; }
.ah-chip { font-size: 10.5px; border-radius: 999px; padding: 1px 8px; border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary); flex: none; }
.ah-chip.doing { color: var(--dsw-alias-state-warn-primary); border-color: currentColor; }
.ah-chip.done { color: var(--dsw-alias-state-success-primary); border-color: currentColor; }
.ah-chip.blocked { color: var(--dsw-alias-state-error-primary); border-color: currentColor; }
.ah-task-owner { font-size: 11px; color: var(--dsw-alias-label-secondary); flex: none; max-width: 120px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ah-select { font: inherit; font-size: 11.5px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 2px 4px; }
.ah-flash { margin: 0 0 14px; padding: 8px 12px; border-radius: 8px; font-size: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  color: var(--dsw-alias-state-error-primary); border: 1px solid var(--dsw-alias-state-error-primary); }
.ah-hint { margin-top: 18px; font-size: 11.5px; line-height: 1.7; color: var(--dsw-alias-label-secondary); }
.ah-pipeline { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 10px; padding: 12px 14px; }
.ah-pipeline-row { display: flex; gap: 8px; align-items: center; }
.ah-pipeline-opts { margin-top: 8px; flex-wrap: wrap; }
.ah-pipeline-opts .ah-pipe-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.ah-pipeline-opts .ah-select { font-size: 11.5px; padding: 3px 6px; }
.ah-pipe-result { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 9px; }
.ah-pipe-label { font-size: 10.5px; letter-spacing: .07em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); margin-bottom: 4px; }
.ah-pipe-plan { margin: 0; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 170px; overflow: auto; color: var(--dsw-alias-label-secondary); }
.ah-pipe-step { display: flex; gap: 8px; align-items: baseline; font-size: 12px; }
.ah-pipe-step .st { flex: none; color: var(--dsw-alias-state-success-primary); font-size: 11px; }
.ah-pipe-step.error .st { color: var(--dsw-alias-state-error-primary); }
.ah-pipe-route { font-size: 12px; color: var(--dsw-alias-label-secondary); }
`

    function translate(locale, key) {
      const fallback = DICT.en[key] || key
      if (!locale) return fallback
      try {
        const active = String(locale.getLocale ? locale.getLocale().active : 'en')
        const cur = /^zh/i.test(active) ? DICT.zh : DICT.en
        return cur[key] || fallback
      } catch (err) {
        return fallback
      }
    }

    async function request(path, payload) {
      const init = payload === undefined
        ? { method: 'GET', headers: { accept: 'application/json' }, credentials: 'same-origin' }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(payload),
            credentials: 'same-origin',
          }
      const res = await fetch(path, init)
      let body = null
      try { body = await res.json() } catch (err) { body = null }
      if (!res.ok || !body || body.ok === false) {
        const reason = body && body.error ? body.error : ('HTTP ' + res.status)
        throw new Error(reason)
      }
      return body
    }

    function timeAgo(ts, now, t) {
      const seconds = Math.max(0, Math.round((now - ts) / 1000))
      if (seconds < 60) return t('panel.time.just')
      const minutes = Math.round(seconds / 60)
      return minutes + ' ' + t('panel.time.min')
    }

    function statusLabel(t, status) {
      return t('panel.run.' + status) || status
    }

    function formatTokens(value) {
      const number = Number(value || 0)
      if (number >= 1000000) return (number / 1000000).toFixed(2) + 'M'
      if (number >= 1000) return (number / 1000).toFixed(1) + 'k'
      return String(number)
    }

    function tokenSummary(t, tokens) {
      const value = tokens || {}
      const parts = [t('panel.usage.in') + ' ' + formatTokens(value.input)]
      parts.push(t('panel.usage.out') + ' ' + formatTokens(value.output))
      if (value.reasoning) parts.push(t('panel.usage.reasoning') + ' ' + formatTokens(value.reasoning))
      if (value.cached) parts.push(t('panel.usage.cached') + ' ' + formatTokens(value.cached))
      return parts.join(' · ')
    }

    function useHub(t) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      const mounted = useRef(true)

      const refresh = useCallback(async (showSpinner) => {
        if (showSpinner) setRefreshing(true)
        try {
          const body = await request(API.state + '?lite=1')
          if (!mounted.current) return
          setSnapshot(body.snapshot || null)
          setError(null)
        } catch (err) {
          if (!mounted.current) return
          setError((err && err.message) || t('panel.error'))
        } finally {
          if (mounted.current && showSpinner) setRefreshing(false)
        }
      }, [])

      useEffect(() => {
        mounted.current = true
        refresh(false)
        const timer = setInterval(() => { refresh(false) }, 5000)
        return () => {
          mounted.current = false
          clearInterval(timer)
        }
      }, [])

      return { snapshot, error, refreshing, refresh, setError }
    }

    function AgentCard(props) {
      const { agent, t, onLaunch, onCancel, busy, onProbe, onSetModel } = props
      const [open, setOpen] = useState(false)
      const [draft, setDraft] = useState('')
      const [modelOptions, setModelOptions] = useState(null)
      const [modelBusy, setModelBusy] = useState(false)
      const state = agent.running ? 'running' : (agent.available ? 'ready' : 'missing')
      const canChooseModel = agent.modelEditable !== false && (Boolean(agent.model) || agent.id === 'opencode' || agent.id === 'ollama')

      const loadModels = async () => {
        if (modelOptions || modelBusy) return
        setModelBusy(true)
        try {
          const body = await request(API.models + '?agent=' + encodeURIComponent(agent.id))
          setModelOptions(Array.isArray(body.models) ? body.models : [])
        } catch (err) {
          setModelOptions([])
        } finally {
          setModelBusy(false)
        }
      }

      const chooseModel = async (event) => {
        const value = event.target.value
        if (!value || value === agent.model) return
        setModelBusy(true)
        try {
          await onSetModel(agent, value)
        } finally {
          setModelBusy(false)
        }
      }

      const current = agent.model || ''
      const options = []
      const seen = new Set()
      const addOption = (value, label) => {
        if (!value || seen.has(value)) return
        seen.add(value)
        options.push(h('option', { value, key: value }, label))
      }
      if (current) addOption(current, current)
      for (const model of modelOptions || []) {
        const value = model.value || model.id
        const max = model.efforts && model.efforts.indexOf('max') >= 0 ? ' · max' : ''
        addOption(value, (model.name || model.model || model.id || value) + (model.free ? ' · ' + t('panel.run.free') : '') + max)
      }

      const launch = () => {
        const prompt = draft.trim()
        if (!prompt) return
        onLaunch(agent, prompt)
        setDraft('')
      }

      return h('div', { className: 'ah-card' }, [
        h('div', { className: 'ah-card-top', key: 'top' }, [
          h('span', { className: 'ah-dot ' + state, key: 'dot' }),
          h('span', { className: 'ah-name', title: agent.name, key: 'name' }, agent.name),
          agent.role && agent.role !== 'general'
            ? h('span', { className: 'ah-role ' + (agent.role === 'hand' ? 'hands' : agent.role === 'both' ? 'brain' : agent.role), key: 'role' }, t('panel.role.' + agent.role))
            : null,
          h('span', { className: 'ah-badge', key: 'badge' }, t('panel.agent.' + (state === 'ready' ? 'ready' : state === 'running' ? 'running' : 'missing'))),
        ]),
        h('div', { className: 'ah-path', title: agent.executable || '', key: 'path' }, agent.executable || t('panel.none')),
        canChooseModel
          ? h('div', { className: 'ah-model-row', key: 'modelrow' }, [
              h('span', { className: 'ah-model-label', key: 'label' }, t('panel.model')),
              h('select', {
                className: 'ah-select ah-model-select', key: 'select', value: current,
                disabled: modelBusy || !agent.available,
                onFocus: loadModels, onChange: chooseModel,
                title: agent.model || '',
              }, options.length ? options : [h('option', { value: current, key: 'current' }, current || t('panel.model.default'))]),
            ])
          : (agent.model ? h('div', { className: 'ah-model', title: agent.model, key: 'model' }, agent.model) : null),
        agent.quota ? h('div', { className: 'ah-quota', key: 'quota' }, t('panel.quota.' + agent.quota) || agent.quota) : null,
        agent.note ? h('div', { className: 'ah-note', key: 'note' }, agent.note) : null,
        h('div', { className: 'ah-row', key: 'actions' }, [
          h('button', {
            className: 'ah-btn small', key: 'run', disabled: !agent.available || agent.running || busy,
            onClick: () => setOpen(!open),
          }, t('panel.agent.run')),
          h('button', {
            className: 'ah-btn small', key: 'probe', disabled: busy,
            onClick: () => onProbe(agent),
          }, t('panel.agent.probe')),
          agent.running ? h('button', {
            className: 'ah-btn small danger', key: 'cancel',
            onClick: () => onCancel(agent),
          }, t('panel.agent.cancel')) : null,
        ]),
        open ? h('div', { className: 'ah-prompt', key: 'prompt' }, [
          h('textarea', {
            className: 'ah-input', key: 'input', rows: 3, value: draft,
            placeholder: t('panel.agent.prompt.placeholder'),
            onChange: (event) => setDraft(event.target.value),
          }),
          h('div', { className: 'ah-row', key: 'send' }, [
            h('button', { className: 'ah-btn primary small', key: 'go', disabled: busy || !draft.trim(), onClick: launch }, t('panel.agent.send')),
          ]),
        ]) : null,
      ])
    }

    function RunRow(props) {
      const { run, t, now, onCancel, onRetry } = props
      const [open, setOpen] = useState(false)
      const [full, setFull] = useState(null)
      const [loading, setLoading] = useState(false)

      // Lite snapshots carry metadata only: fetch the full record once the row
      // is opened (and again if the run finished while it was open).
      useEffect(() => {
        if (!open || !run.lite) return undefined
        if (full && full.id === run.id && full.status === run.status) return undefined
        let alive = true
        setLoading(true)
        request(API.runDetail + '?id=' + encodeURIComponent(run.id))
          .then((body) => { if (alive && body && body.run) setFull(body.run) })
          .catch(() => {})
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [open, run.id, run.lite, run.status, full])

      const shown = full && full.id === run.id ? full : run
      const meta = [
        shown.model ? 'model=' + shown.model : '',
        shown.thread ? 'thread=' + shown.thread : '',
        shown.sessionMode ? 'session=' + shown.sessionMode : '',
        typeof shown.cost === 'number' ? 'cost=$' + shown.cost.toFixed(4) : '',
        shown.tokens ? 'tokens=' + ((shown.tokens.input || 0) + (shown.tokens.output || 0))
          : (shown.status === 'done' ? t('panel.run.tokensUnknown') : ''),
        shown.finishedAt && shown.startedAt ? 'duration=' + ((shown.finishedAt - shown.startedAt) / 1000).toFixed(1) + 's' : '',
      ].filter(Boolean).join(' · ')
      const detailText = [
        meta,
        shown.output || (loading ? '…' : ''),
        shown.status !== 'done' && shown.stderr ? '[stderr]\n' + shown.stderr : '',
        shown.warnings && shown.warnings.length ? '[warn] ' + shown.warnings.join(' · ') : '',
        shown.error ? '[error] ' + shown.error : '',
      ].filter(Boolean).join('\n\n')
      return h('div', { className: 'ah-run' }, [
        h('div', { className: 'ah-run-head', key: 'head', onClick: () => setOpen(!open) }, [
          h('span', { className: 'ah-run-agent', key: 'agent' }, run.agentName || run.agentId),
          h('span', { className: 'ah-run-prompt', key: 'prompt', title: shown.prompt }, shown.prompt),
          run.cost != null ? h('span', {
            className: 'ah-run-cost', key: 'cost', title: t('panel.run.cost') + ': $' + Number(run.cost).toFixed(4),
          }, Number(run.cost) === 0 ? t('panel.run.free') : '$' + Number(run.cost).toFixed(4)) : null,
          h('span', { className: 'ah-run-time', key: 'time' }, timeAgo(run.startedAt, now, t)),
          h('span', { className: 'ah-run-status ' + run.status, key: 'status' }, statusLabel(t, run.status)),
          run.status === 'running' ? h('button', {
            className: 'ah-btn small danger', key: 'cancel',
            onClick: (event) => { event.stopPropagation(); onCancel(run) },
          }, '×') : h('button', {
            className: 'ah-btn small', key: 'retry',
            onClick: (event) => { event.stopPropagation(); onRetry(run) },
          }, t('panel.run.retry')),
        ]),
        open ? h('pre', { className: 'ah-pre', key: 'out' }, detailText) : null,
      ])
    }

    function TaskRow(props) {
      const { task, t, onStatus, onRemove, busy } = props
      return h('div', { className: 'ah-task' }, [
        h('span', { className: 'ah-chip ' + task.status, key: 'chip' }, t('panel.status.' + task.status) || task.status),
        h('span', { className: 'ah-task-title' + (task.status === 'done' ? ' done' : ''), key: 'title', title: task.title }, task.title),
        h('span', { className: 'ah-task-owner', key: 'owner', title: task.owner || '' }, task.owner || t('panel.none')),
        h('select', {
          className: 'ah-select', key: 'sel', value: task.status, disabled: busy,
          onChange: (event) => onStatus(task, event.target.value),
        }, ['todo', 'doing', 'done', 'blocked'].map((value) => h('option', { value, key: value }, t('panel.status.' + value)))),
        h('button', { className: 'ah-btn small danger', key: 'del', disabled: busy, onClick: () => onRemove(task) }, '×'),
      ])
    }

    function AgentHubPage() {
      const locale = React.useContext(LocaleContext)
      const [localeTick, setLocaleTick] = useState(0)
      const t = (key) => translate(locale, key)
      const hub = useHub(t)
      const [flash, setFlash] = useState(null)
      const [busy, setBusy] = useState('')
      const [newTask, setNewTask] = useState('')
      const [newOwner, setNewOwner] = useState('')
      const [pipelineGoal, setPipelineGoal] = useState('')
      const [pipelineHand, setPipelineHand] = useState('')
      const [pipelineMaxSteps, setPipelineMaxSteps] = useState(3)
      const [pipelineReview, setPipelineReview] = useState(false)
      const [pipelineWorktree, setPipelineWorktree] = useState(true)
      const [pipelinePlanReview, setPipelinePlanReview] = useState(true)
      const [pipelineDiffReview, setPipelineDiffReview] = useState(false)
      const [pipelineAsync, setPipelineAsync] = useState(false)
      const [pipelineAsyncId, setPipelineAsyncId] = useState('')
      const [pipelineAsyncStatus, setPipelineAsyncStatus] = useState('')
      const [pipelineCancelBusy, setPipelineCancelBusy] = useState(false)
      const [pipelineBusy, setPipelineBusy] = useState(false)
      const [pipelineResult, setPipelineResult] = useState(null)
      const [pipelineError, setPipelineError] = useState(null)
      const [usageDays, setUsageDays] = useState(1)
      const [usage, setUsage] = useState(null)
      const [usageBusy, setUsageBusy] = useState(false)
      const [usageError, setUsageError] = useState(null)
      const [missionGoal, setMissionGoal] = useState('')
      const [missionCwd, setMissionCwd] = useState('')
      const [missionAutonomy, setMissionAutonomy] = useState('supervised')
      const [missionTrigger, setMissionTrigger] = useState('manual')
      const [missionEvery, setMissionEvery] = useState(60)
      const [missionBusy, setMissionBusy] = useState('')
      const [missionError, setMissionError] = useState(null)
      const [memoryText, setMemoryText] = useState('')

      useEffect(() => {
        if (!locale || typeof locale.subscribe !== 'function') return undefined
        return locale.subscribe(() => setLocaleTick((tick) => tick + 1))
      }, [locale])

      const snapshot = hub.snapshot
      const now = snapshot ? snapshot.now : Date.now()

      const act = async (key, label, work) => {
        setBusy(key)
        setFlash(null)
        try { await work() } catch (err) { setFlash(label + ': ' + ((err && err.message) || err)) }
        finally { setBusy(''); hub.refresh(false) }
      }

      const launch = (agent, prompt) => act('run:' + agent.id, agent.name, async () => {
        await request(API.run, { agentId: agent.id, prompt })
      })
      const cancelRun = (target) => act('cancel:' + target.id, target.agentName || target.agentId, async () => {
        await request(API.cancel, { runId: target.id })
      })
      const retryRun = (target) => act('retry:' + target.id, target.agentName || target.agentId, async () => {
        await request(API.run, {
          agentId: target.agentId,
          prompt: target.prompt,
          thread: target.thread || undefined,
        })
      })
      const cancelAgent = (agent) => {
        const runs = snapshot ? snapshot.runs : []
        const active = runs.find((item) => item.agentId === agent.id && item.status === 'running')
        if (active) cancelRun(active)
        else hub.refresh(false)
      }
      const probe = (agent) => act('probe:' + agent.id, agent.name, async () => {
        await request(API.probe, { agentId: agent.id })
      })
      const setModel = (agent, model) => act('model:' + agent.id, agent.name, async () => {
        await request(API.setModel, { agentId: agent.id, model })
      })
      const addTask = () => {
        const title = newTask.trim()
        if (!title) return
        act('board:add', 'board', async () => {
          await request(API.board, { op: 'add', title, owner: newOwner.trim() || 'any' })
          setNewTask('')
          setNewOwner('')
        })
      }
      const setTaskStatus = (task, status) => act('board:status', task.id, async () => {
        await request(API.board, { op: 'update', id: task.id, patch: { status }, version: task.version })
      })
      const removeTask = (task) => act('board:remove', task.id, async () => {
        await request(API.board, { op: 'remove', id: task.id })
      })

      const runPipeline = async () => {
        const goal = pipelineGoal.trim()
        if (!goal || pipelineBusy) return
        setPipelineBusy(true)
        setPipelineError(null)
        setPipelineResult(null)
        const payload = {
          goal,
          hand: pipelineHand || undefined,
          maxSteps: pipelineMaxSteps,
          review: pipelineReview,
          worktree: pipelineWorktree ? 'auto' : 'off',
          planReview: pipelinePlanReview ? 'auto' : 'off',
          diffReview: pipelineDiffReview ? 'auto' : 'off',
        }
        try {
          if (pipelineAsync) {
            const body = await request(API.pipeline, Object.assign({ wait: false }, payload))
            setPipelineAsyncId(body.pipelineId || '')
            setPipelineAsyncStatus('running')
            setPipelineGoal('')
            return
          }
          const body = await request(API.pipeline, payload)
          setPipelineResult(body.pipeline || null)
          setPipelineGoal('')
        } catch (err) {
          setPipelineError((err && err.message) || t('panel.pipeline.failed'))
        } finally {
          if (!pipelineAsync) setPipelineBusy(false)
          hub.refresh(false)
        }
      }

      const cancelPipeline = async () => {
        if (!pipelineAsyncId || pipelineCancelBusy) return
        setPipelineCancelBusy(true)
        try {
          await request(API.pipelineCancel, { pipelineId: pipelineAsyncId })
        } catch (err) {
          setPipelineError((err && err.message) || 'cancel failed')
        } finally {
          setPipelineCancelBusy(false)
        }
      }

      useEffect(() => {
        if (!pipelineAsyncId) return undefined
        let stopped = false
        const tick = async () => {
          try {
            const body = await request(API.pipelineStatus + '?id=' + encodeURIComponent(pipelineAsyncId))
            if (stopped) return
            setPipelineAsyncStatus(body.status || '')
            if (body.status === 'done' || body.status === 'cancelled' || body.status === 'error') {
              setPipelineResult(body.pipeline || null)
              setPipelineError(body.status === 'done' ? null : (body.error || null))
              setPipelineAsyncId('')
              setPipelineBusy(false)
            }
          } catch (err) {
            if (!stopped) {
              setPipelineError((err && err.message) || 'pipeline status failed')
              setPipelineAsyncId('')
              setPipelineBusy(false)
            }
          }
        }
        tick()
        const timer = setInterval(tick, 3000)
        return () => { stopped = true; clearInterval(timer) }
      }, [pipelineAsyncId])

      const createMission = async () => {
        const goal = missionGoal.trim()
        if (!goal || missionBusy) return
        setMissionBusy('create')
        setMissionError(null)
        try {
          await request(API.mission, {
            op: 'create',
            goal,
            cwd: missionCwd.trim() || undefined,
            autonomy: missionAutonomy,
            trigger: missionTrigger,
            everyMinutes: missionEvery,
          })
          setMissionGoal('')
          hub.refresh(false)
        } catch (err) {
          setMissionError((err && err.message) || 'mission create failed')
        } finally {
          setMissionBusy('')
        }
      }

      const missionAction = (op, id) => {
        if (missionBusy) return
        setMissionBusy(op + ':' + id)
        setMissionError(null)
        request(API.mission, { op, id })
          .then(() => hub.refresh(false))
          .catch((err) => setMissionError((err && err.message) || (op + ' failed')))
          .finally(() => setMissionBusy(''))
      }

      const addMemory = async () => {
        const text = memoryText.trim()
        if (!text) return
        setMissionBusy('memory')
        try {
          await request(API.memory, { op: 'add', text, kind: 'note', cwd: missionCwd.trim() || undefined })
          setMemoryText('')
          hub.refresh(false)
        } catch (err) {
          setMissionError((err && err.message) || 'memory add failed')
        } finally {
          setMissionBusy('')
        }
      }


      const loadUsage = async (days, force) => {
        setUsageBusy(true)
        setUsageError(null)
        try {
          const body = await request(API.usage + '?days=' + days + (force ? '&refresh=true' : ''))
          setUsage(body.usage || null)
        } catch (err) {
          setUsageError((err && err.message) || 'usage error')
        } finally {
          setUsageBusy(false)
        }
      }

      useEffect(() => {
        loadUsage(usageDays, false)
      }, [usageDays])

      const agents = snapshot ? snapshot.agents : []
      const runs = snapshot ? snapshot.runs : []
      const hands = agents.filter((agent) => agent.role === 'hand' || agent.role === 'both')
      const tasks = snapshot && snapshot.board ? snapshot.board.items : []
      const groups = [
        { key: 'brain', label: t('panel.role.brain'), items: agents.filter((agent) => agent.role === 'brain' || agent.role === 'both') },
        { key: 'hand', label: t('panel.role.hand'), items: agents.filter((agent) => agent.role === 'hand') },
        { key: 'general', label: t('panel.role.general'), items: agents.filter((agent) => !agent.role || agent.role === 'general') },
      ].filter((group) => group.items.length > 0)

      return h('div', { className: 'ah-page' }, [
        h('style', { key: 'style' }, CSS),
        h('div', { className: 'ah-inner', key: 'inner' }, [
          h('div', { className: 'ah-head', key: 'head' }, [
            h('div', { key: 'titles' }, [
              h('h1', { className: 'ah-title', key: 'title' }, t('panel.title')),
              h('p', { className: 'ah-sub', key: 'sub' }, t('panel.subtitle')),
            ]),
            h('div', { className: 'ah-head-actions', key: 'actions' }, [
              h('button', {
                className: 'ah-btn', key: 'refresh', disabled: hub.refreshing,
                onClick: () => hub.refresh(true),
              }, hub.refreshing ? t('panel.refreshing') : t('panel.refresh')),
            ]),
          ]),
          (hub.error || flash) ? h('div', { className: 'ah-flash', key: 'flash' }, hub.error ? (t('panel.error') + ': ' + hub.error) : flash) : null,
          h('details', { className: 'ah-section ah-section-collapsible', key: 'missions' }, [
            h('summary', { className: 'ah-section-head', key: 'h' }, [
              h('h2', { className: 'ah-section-title', key: 't' }, 'Mission 控制台（实验）'),
              h('span', { className: 'ah-section-note', key: 'n' }, 'V2 · 自治等级 / 审批 / 恢复 / 回滚 · 实战 0 使用，默认收起'),
            ]),
            h('div', { className: 'ah-pipeline', key: 'box' }, [
              h('div', { className: 'ah-pipeline-row', key: 'form' }, [
                h('input', {
                  className: 'ah-input', key: 'goal', value: missionGoal, disabled: Boolean(missionBusy),
                  placeholder: 'Mission 目标：例如“把登录页迁移到新组件并补测试”',
                  onChange: (event) => setMissionGoal(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Enter') createMission() },
                }),
                h('input', {
                  className: 'ah-input', key: 'cwd', value: missionCwd, disabled: Boolean(missionBusy),
                  placeholder: '项目目录（默认当前）', style: { maxWidth: '220px' },
                  onChange: (event) => setMissionCwd(event.target.value),
                }),
                h('select', {
                  className: 'ah-select', key: 'autonomy', value: missionAutonomy, disabled: Boolean(missionBusy),
                  onChange: (event) => setMissionAutonomy(event.target.value),
                }, [
                  h('option', { value: 'suggest', key: 'suggest' }, 'suggest（只计划）'),
                  h('option', { value: 'supervised', key: 'supervised' }, 'supervised（执行前审批）'),
                  h('option', { value: 'pr-only', key: 'pr-only' }, 'pr-only（保留分支）'),
                  h('option', { value: 'auto', key: 'auto' }, 'auto（自动合并）'),
                ]),
                h('select', {
                  className: 'ah-select', key: 'trigger', value: missionTrigger, disabled: Boolean(missionBusy),
                  onChange: (event) => setMissionTrigger(event.target.value),
                }, [
                  h('option', { value: 'manual', key: 'manual' }, '手动'),
                  h('option', { value: 'once', key: 'once' }, '立即'),
                  h('option', { value: 'interval', key: 'interval' }, '周期'),
                ]),
                missionTrigger === 'interval'
                  ? h('input', {
                      className: 'ah-input', key: 'every', type: 'number', min: 1, value: missionEvery,
                      style: { maxWidth: '80px' }, disabled: Boolean(missionBusy),
                      onChange: (event) => setMissionEvery(Number(event.target.value) || 60),
                    })
                  : null,
                h('button', {
                  className: 'ah-btn primary', key: 'create',
                  disabled: Boolean(missionBusy) || !missionGoal.trim(), onClick: createMission,
                }, '创建 Mission'),
              ]),
              missionError ? h('div', { className: 'ah-flash', key: 'err', style: { marginTop: '8px', marginBottom: 0 } }, missionError) : null,
              (snapshot && (snapshot.missionCount != null ? snapshot.missionCount : (snapshot.missions || []).length)) || 0
                ? h('div', { key: 'list', style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' } },
                    (snapshot.missions || []).slice(0, 10).map((mission) => {
                      const chip = mission.status === 'done' ? 'done'
                        : mission.status === 'failed' ? 'blocked'
                          : mission.status === 'cancelled' || mission.status === 'rolled-back' ? 'todo' : 'doing'
                      const buttons = []
                      if (mission.status === 'pending' || mission.status === 'interrupted') {
                        buttons.push(h('button', { className: 'ah-btn small', key: 'run', disabled: Boolean(missionBusy), onClick: () => missionAction('run', mission.id) }, '运行'))
                      }
                      if (mission.status === 'running') {
                        buttons.push(h('button', { className: 'ah-btn small danger', key: 'cancel', disabled: Boolean(missionBusy), onClick: () => missionAction('cancel', mission.id) }, '取消'))
                      }
                      if (mission.status === 'awaiting_approval') {
                        buttons.push(h('button', { className: 'ah-btn small primary', key: 'approve', disabled: Boolean(missionBusy), onClick: () => missionAction('approve', mission.id) }, '批准执行'))
                        buttons.push(h('button', { className: 'ah-btn small danger', key: 'cancel', disabled: Boolean(missionBusy), onClick: () => missionAction('cancel', mission.id) }, '取消'))
                      }
                      if (mission.status === 'awaiting_merge') {
                        buttons.push(h('button', { className: 'ah-btn small primary', key: 'merge', disabled: Boolean(missionBusy), onClick: () => missionAction('approve', mission.id) }, '批准合并'))
                      }
                      if (mission.status === 'failed' || mission.status === 'interrupted') {
                        buttons.push(h('button', { className: 'ah-btn small', key: 'resume', disabled: Boolean(missionBusy), onClick: () => missionAction('resume', mission.id) }, '恢复'))
                      }
                      if (mission.status === 'done' && (mission.mergedCommits || []).length) {
                        buttons.push(h('button', { className: 'ah-btn small danger', key: 'rollback', disabled: Boolean(missionBusy), onClick: () => missionAction('rollback', mission.id) }, '回滚'))
                      }
                      return h('div', { className: 'ah-pipe-step', key: mission.id }, [
                        h('span', { className: 'ah-chip ' + chip, key: 'chip' }, mission.status),
                        h('span', { className: 'ah-run-prompt', key: 'goal', title: mission.goal },
                          mission.goal + ' · ' + mission.autonomy + (mission.lastError ? ' · ' + mission.lastError : '')),
                        ...buttons,
                      ])
                    }))
                : h('div', { className: 'ah-section-note', key: 'empty', style: { marginTop: '8px' } }, '还没有 Mission。建议先用 supervised 试一条。'),
              h('div', { className: 'ah-pipeline-row', key: 'memory', style: { marginTop: '10px' } }, [
                h('input', {
                  className: 'ah-input', key: 'text', value: memoryText, disabled: Boolean(missionBusy),
                  placeholder: '写入项目记忆（约定/踩坑/决策），会注入后续 brain+hand 提示词',
                  onChange: (event) => setMemoryText(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Enter') addMemory() },
                }),
                h('button', { className: 'ah-btn small', key: 'add', disabled: Boolean(missionBusy) || !memoryText.trim(), onClick: addMemory },
                  '记住' + (snapshot && snapshot.memoryCount ? ' (' + snapshot.memoryCount + ')' : '')),
              ]),
            ]),
          ]),
          h('section', { className: 'ah-section', key: 'pipeline' }, [
            h('div', { className: 'ah-section-head', key: 'h' }, [
              h('h2', { className: 'ah-section-title', key: 't' }, t('panel.pipeline')),
              pipelineResult ? h('span', { className: 'ah-section-note', key: 'route' },
                pipelineResult.brain.name + ' → ' + pipelineResult.hand.name) : null,
            ]),
            h('div', { className: 'ah-pipeline', key: 'box' }, [
              h('div', { className: 'ah-pipeline-row', key: 'row' }, [
                h('input', {
                  className: 'ah-input', key: 'goal', value: pipelineGoal, disabled: pipelineBusy,
                  placeholder: t('panel.pipeline.placeholder'),
                  onChange: (event) => setPipelineGoal(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Enter') runPipeline() },
                }),
                h('button', {
                  className: 'ah-btn primary', key: 'go',
                  disabled: pipelineBusy || !pipelineGoal.trim(), onClick: runPipeline,
                }, pipelineBusy ? t('panel.pipeline.running') : t('panel.pipeline.run')),
              ]),
              h('div', { className: 'ah-pipeline-row ah-pipeline-opts', key: 'opts' }, [
                h('label', { className: 'ah-pipe-label', key: 'hl' }, t('panel.pipeline.hand')),
                h('select', {
                  className: 'ah-select', key: 'hand', value: pipelineHand, disabled: pipelineBusy,
                  onChange: (event) => setPipelineHand(event.target.value),
                }, [
                  h('option', { value: '', key: 'auto' }, t('panel.pipeline.auto')),
                  ...hands.map((agent) => h('option', { value: agent.id, key: agent.id }, agent.name)),
                ]),
                h('label', { className: 'ah-pipe-label', key: 'ml' }, t('panel.pipeline.maxsteps')),
                h('select', {
                  className: 'ah-select', key: 'max', value: String(pipelineMaxSteps), disabled: pipelineBusy,
                  onChange: (event) => setPipelineMaxSteps(Number(event.target.value)),
                }, [1, 2, 3, 4, 5].map((value) => h('option', { value: String(value), key: String(value) }, String(value)))),
                h('label', { className: 'ah-pipe-label', key: 'rl' }, [
                  h('input', {
                    type: 'checkbox', key: 'cb', checked: pipelineReview, disabled: pipelineBusy,
                    onChange: (event) => setPipelineReview(event.target.checked),
                  }),
                  ' ' + t('panel.pipeline.reviewFlag'),
                ]),
                h('label', { className: 'ah-pipe-label', key: 'wl' }, [
                  h('input', {
                    type: 'checkbox', key: 'cb', checked: pipelineWorktree, disabled: pipelineBusy,
                    onChange: (event) => setPipelineWorktree(event.target.checked),
                  }),
                  ' ' + t('panel.pipeline.worktree'),
                ]),
                h('label', { className: 'ah-pipe-label', key: 'pl' }, [
                  h('input', {
                    type: 'checkbox', key: 'cb', checked: pipelinePlanReview, disabled: pipelineBusy,
                    onChange: (event) => setPipelinePlanReview(event.target.checked),
                  }),
                  ' ' + t('panel.pipeline.planReview'),
                ]),
                h('label', { className: 'ah-pipe-label', key: 'dl' }, [
                  h('input', {
                    type: 'checkbox', key: 'cb', checked: pipelineDiffReview, disabled: pipelineBusy,
                    onChange: (event) => setPipelineDiffReview(event.target.checked),
                  }),
                  ' ' + t('panel.pipeline.diffReview'),
                ]),
                h('label', { className: 'ah-pipe-label', key: 'al' }, [
                  h('input', {
                    type: 'checkbox', key: 'cb', checked: pipelineAsync, disabled: pipelineBusy,
                    onChange: (event) => setPipelineAsync(event.target.checked),
                  }),
                  ' ' + t('panel.pipeline.async'),
                ]),
              ]),
              pipelineAsyncId
                ? h('div', { className: 'ah-pipeline-row', key: 'async', style: { marginTop: '8px' } }, [
                    h('span', { className: 'ah-section-note', key: 's' },
                      t('panel.pipeline.asyncRunning') + ': ' + pipelineAsyncId + ' (' + pipelineAsyncStatus + ')'),
                    h('button', {
                      className: 'ah-btn small danger', key: 'cancel', disabled: pipelineCancelBusy,
                      onClick: cancelPipeline,
                    }, pipelineCancelBusy ? '…' : t('panel.pipeline.cancel')),
                  ])
                : null,
              pipelineError ? h('div', { className: 'ah-flash', key: 'err', style: { marginTop: '10px', marginBottom: 0 } }, pipelineError) : null,
              pipelineResult ? h('div', { className: 'ah-pipe-result', key: 'result' }, [
                h('div', { key: 'plan' }, [
                  h('div', { className: 'ah-pipe-label', key: 'l' }, t('panel.pipeline.plan')),
                  h('pre', { className: 'ah-pipe-plan', key: 'p' }, pipelineResult.plan || ''),
                ]),
                h('div', { key: 'steps' }, [
                  h('div', { className: 'ah-pipe-label', key: 'l' }, t('panel.pipeline.steps') + ' (' + (pipelineResult.steps ? pipelineResult.steps.length : 0) + ')'),
                  pipelineResult.steps && pipelineResult.steps.length
                    ? h('div', { key: 'list' }, pipelineResult.steps.map((step, index) => {
                        const status = step.status || (step.run && step.run.status) || '?'
                        const verify = step.verification && step.verification.status && step.verification.status !== 'unverified'
                          ? ' · ' + step.verification.status
                          : ''
                        const wt = step.worktree
                          ? ' · wt' + (step.worktree.merged ? '✓' : (step.worktree.error ? '✗' : ''))
                          : ''
                        return h('div', {
                          className: 'ah-pipe-step' + (status === 'done' ? '' : ' error'), key: String(index),
                        }, [
                          h('span', { className: 'st', key: 's' }, (index + 1) + '. ' + status
                            + (step.attempts > 1 ? ' ×' + step.attempts : '')
                            + (step.agentId ? ' · ' + step.agentId : '') + verify + wt),
                          h('span', { className: 'ah-run-prompt', key: 't', title: step.text }, step.text),
                        ])
                      }))
                    : h('div', { className: 'ah-empty', key: 'none' }, t('panel.pipeline.empty')),
                  typeof pipelineResult.elapsedMs === 'number'
                    ? h('div', { className: 'ah-section-note', key: 'meta' },
                        (pipelineResult.planSource ? 'plan=' + pipelineResult.planSource + ' · ' : '')
                        + (pipelineResult.elapsedMs / 1000).toFixed(1) + 's · $' + Number(pipelineResult.totalCost || 0).toFixed(4)
                        + (pipelineResult.worktree && pipelineResult.worktree.used
                          ? ' · wt ' + (pipelineResult.worktree.merged || 0) + '/' + (pipelineResult.worktree.branches || 0)
                          : ''))
                    : null,
                ]),
                pipelineResult.planReview && pipelineResult.planReview.enabled
                  ? h('div', { key: 'planreview' }, [
                      h('div', { className: 'ah-pipe-label', key: 'l' },
                        t('panel.pipeline.planReview') + ': ' + pipelineResult.planReview.critic.name
                        + ' · ' + pipelineResult.planReview.verdict
                        + ' · ' + pipelineResult.planReview.issues.length + ' issues'
                        + (pipelineResult.planReview.blockers ? ' (' + pipelineResult.planReview.blockers + ' blockers)' : '')
                        + (pipelineResult.planReview.revised ? ' · ' + t('panel.pipeline.revised') : '')),
                      pipelineResult.planReview.issues.length
                        ? h('div', { className: 'ah-section-note', key: 'i' },
                            pipelineResult.planReview.issues.slice(0, 4)
                              .map((issue) => '[' + issue.severity + '] ' + issue.claim).join(' ｜ '))
                        : null,
                    ])
                  : null,
                pipelineResult.diffReview && !pipelineResult.diffReview.error
                  ? h('div', { key: 'diffreview' }, [
                      h('div', { className: 'ah-pipe-label', key: 'l' },
                        t('panel.pipeline.diffReview') + ': ' + pipelineResult.diffReview.critic.name
                        + ' · ' + pipelineResult.diffReview.verdict
                        + ' · ' + pipelineResult.diffReview.issues.length + ' issues'),
                      pipelineResult.diffReview.issues.length
                        ? h('div', { className: 'ah-section-note', key: 'i' },
                            pipelineResult.diffReview.issues.slice(0, 4)
                              .map((issue) => '[' + issue.severity + '] ' + issue.claim).join(' ｜ '))
                        : null,
                    ])
                  : null,
                pipelineResult.review ? h('div', { key: 'review' }, [
                  h('div', { className: 'ah-pipe-label', key: 'l' }, t('panel.pipeline.review')),
                  h('pre', { className: 'ah-pipe-plan', key: 'p' }, pipelineResult.review),
                ]) : null,
              ]) : null,
            ]),
          ]),
          h('section', { className: 'ah-section', key: 'usage' }, [
            h('div', { className: 'ah-section-head', key: 'h' }, [
              h('h2', { className: 'ah-section-title', key: 't' }, t('panel.usage')),
              h('select', {
                className: 'ah-select', key: 'days', value: String(usageDays),
                onChange: (event) => setUsageDays(Number(event.target.value)),
              }, [
                h('option', { value: '1', key: '1' }, t('panel.usage.today')),
                h('option', { value: '7', key: '7' }, t('panel.usage.7')),
                h('option', { value: '30', key: '30' }, t('panel.usage.30')),
              ]),
              h('button', {
                className: 'ah-btn small', key: 'refresh', disabled: usageBusy,
                onClick: () => loadUsage(usageDays, true),
              }, usageBusy ? t('panel.usage.loading') : t('panel.usage.refresh')),
              usage && usage.pluginRuns && usage.pluginRuns.calls
                ? h('span', { className: 'ah-section-note', key: 'note' }, t('panel.usage.pluginRuns') + ': ' + usage.pluginRuns.calls)
                : null,
            ]),
            usageError ? h('div', { className: 'ah-flash', key: 'err' }, usageError) : null,
            usage
              ? h('div', { className: 'ah-usage', key: 'table' }, [
                  h('div', { className: 'ah-usage-row head', key: 'head' }, [
                    h('span', { key: 'a' }, t('panel.agents')),
                    h('span', { key: 'c' }, t('panel.usage.calls')),
                    h('span', { key: 't' }, 'tokens'),
                    h('span', { key: 'x' }, t('panel.usage.cost')),
                    h('span', { key: 'q' }, t('panel.model')),
                  ]),
                  ...(usage.agents || []).map((entry) => h('div', { className: 'ah-usage-row', key: entry.id }, [
                    h('div', { className: 'ah-usage-agent', key: 'a' }, [
                      h('span', { key: 'n' }, entry.name || entry.id),
                      h('span', { className: 'src', key: 's' }, entry.source || ''),
                    ]),
                    h('span', { className: 'ah-usage-num', key: 'c' }, String(entry.calls || 0)),
                    h('span', { className: 'ah-usage-tokens', key: 't', title: tokenSummary(t, entry.tokens) }, tokenSummary(t, entry.tokens)),
                    h('span', {
                      className: 'ah-usage-cost' + (typeof entry.cost === 'number' && entry.cost > 0 ? ' paid' : ''),
                      key: 'x',
                    }, typeof entry.cost === 'number'
                      ? (entry.cost === 0 ? t('panel.run.free') : '$' + entry.cost.toFixed(4))
                      : '—'),
                    h('span', { className: 'ah-usage-tokens', key: 'q' }, entry.quota ? t('panel.quota.' + entry.quota) : '—'),
                  ])),
                  h('div', { className: 'ah-usage-row total', key: 'total' }, [
                    h('span', { key: 'a' }, t('panel.usage.total')),
                    h('span', { className: 'ah-usage-num', key: 'c' }, String((usage.totals && usage.totals.calls) || 0)),
                    h('span', { className: 'ah-usage-tokens', key: 't' }, tokenSummary(t, usage.totals)),
                    h('span', {
                      className: 'ah-usage-cost' + (usage.totals && usage.totals.cost > 0 ? ' paid' : ''),
                      key: 'x',
                    }, usage.totals && typeof usage.totals.cost === 'number'
                      ? (usage.totals.cost === 0 ? t('panel.run.free') : '$' + usage.totals.cost.toFixed(4))
                      : '—'),
                    h('span', { key: 'q' }, ''),
                  ]),
                  (usage.errors || []).length
                    ? h('div', { className: 'ah-usage-error', key: 'errors' }, usage.errors.join(' · '))
                    : null,
                ])
              : h('div', { className: 'ah-empty', key: 'empty' }, usageBusy ? t('panel.usage.loading') : t('panel.usage.empty')),
          ]),
          h('section', { className: 'ah-section', key: 'agents' }, [
            h('div', { className: 'ah-section-head', key: 'h' }, [
              h('h2', { className: 'ah-section-title', key: 't' }, t('panel.agents')),
              h('span', { className: 'ah-section-note', key: 'n' }, String(agents.length)),
            ]),
            agents.length === 0
              ? h('div', { className: 'ah-empty', key: 'empty' }, t('panel.agents.empty'))
              : h('div', { key: 'groups' }, groups.map((group) => h('div', { className: 'ah-group', key: group.key }, [
                  h('div', { className: 'ah-group-title', key: 'title' }, group.label),
                  h('div', { className: 'ah-grid', key: 'grid' }, group.items.map((agent) => h(AgentCard, {
                    key: agent.id, agent, t, busy, onLaunch: launch, onCancel: cancelAgent, onProbe: probe, onSetModel: setModel,
                  }))),
                ]))),
          ]),
          h('section', { className: 'ah-section', key: 'runs' }, [
            h('div', { className: 'ah-section-head', key: 'h' }, [
              h('h2', { className: 'ah-section-title', key: 't' }, t('panel.runs')),
              h('span', { className: 'ah-section-note', key: 'n' }, String(runs.length)),
            ]),
            runs.length === 0
              ? h('div', { className: 'ah-empty', key: 'empty' }, t('panel.runs.empty'))
              : h('div', { className: 'ah-runs', key: 'list' }, runs.map((run) => h(RunRow, {
                  key: run.id, run, t, now, onCancel: cancelRun, onRetry: retryRun,
                }))),
          ]),
          h('section', { className: 'ah-section', key: 'board' }, [
            h('div', { className: 'ah-section-head', key: 'h' }, [
              h('h2', { className: 'ah-section-title', key: 't' }, t('panel.board')),
              snapshot ? h('span', { className: 'ah-section-note', key: 'path', title: t('panel.board.path') + ': ' + snapshot.boardPath }, snapshot.boardPath) : null,
            ]),
            tasks.length === 0
              ? h('div', { className: 'ah-empty', key: 'empty' }, t('panel.board.empty'))
              : h('div', { className: 'ah-board', key: 'board' }, tasks.map((task) => h(TaskRow, {
                  key: task.id, task, t, busy: busy.indexOf('board:') === 0, onStatus: setTaskStatus, onRemove: removeTask,
                }))),
            h('div', { className: 'ah-row', key: 'add', style: { marginTop: '10px' } }, [
              h('input', {
                className: 'ah-input', key: 'title', value: newTask, placeholder: t('panel.board.title'),
                onChange: (event) => setNewTask(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') addTask() },
              }),
              h('input', {
                className: 'ah-input', key: 'owner', style: { maxWidth: '150px' }, value: newOwner,
                placeholder: t('panel.board.owner'),
                onChange: (event) => setNewOwner(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') addTask() },
              }),
              h('button', { className: 'ah-btn primary small', key: 'addbtn', disabled: busy === 'board:add' || !newTask.trim(), onClick: addTask }, t('panel.board.add')),
            ]),
          ]),
          h('p', { className: 'ah-hint', key: 'hint' }, t('panel.handoff')),
        ]),
      ])
    }

    function AgentHubIcon(props) {
      const size = (props && props.size) || 20
      const active = !!(props && props.active)
      const stroke = active ? 'var(--dsw-alias-brand-primary)' : 'currentColor'
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        'aria-hidden': true, style: { display: 'block' },
      }, [
        h('path', { key: 'edges', d: 'M12 12 5.2 6.6M12 12l7-5M12 12l-5.3 6.6M12 12l6 5.8', stroke, strokeWidth: 1.5, strokeLinecap: 'round', opacity: active ? 0.95 : 0.75 }),
        h('circle', { key: 'hub', cx: 12, cy: 12, r: 2.6, fill: active ? 'var(--dsw-alias-brand-primary)' : 'currentColor' }),
        h('circle', { key: 'n1', cx: 5, cy: 6, r: 1.9, fill: stroke }),
        h('circle', { key: 'n2', cx: 19, cy: 6.5, r: 1.9, fill: stroke }),
        h('circle', { key: 'n3', cx: 6.4, cy: 18.8, r: 1.9, fill: stroke }),
        h('circle', { key: 'n4', cx: 18.2, cy: 18.2, r: 1.9, fill: stroke }),
      ])
    }

    const LocaleContext = React.createContext(null)

    return {
      name: NS,
      inject: ['slots'],
      apply(ctx) {
        const getService = (name) => {
          try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined } catch (err) { return undefined }
        }
        const locale = getService('locale')
        if (locale && typeof locale.register === 'function') {
          for (const id of ['en', 'zh', 'zh-CN']) {
            try { ctx.effect(() => locale.register(NS, id, DICT[id] || DICT.en)) } catch (err) { /* duplicate on re-enable is harmless */ }
          }
        }

        const page = () => h(LocaleContext.Provider, { value: locale || null }, h(AgentHubPage))
        const icon = (props) => h(LocaleContext.Provider, { value: locale || null }, h(AgentHubIcon, props))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'agent-hub',
          order: 30,
          label: () => translate(locale, 'panel.title'),
        }, icon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'agent-hub',
        }, page))
      },
    }
  },
})

