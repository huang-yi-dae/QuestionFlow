/**
 * dsh-question-flow — Real DSH Web Client Entry.
 *
 * Verified against local DSH plugin conventions:
 * - Registered via `window.__ModuleLoader__.load({ id: 'dsh-question-flow', factory(require) { ... } })`.
 * - Declares `inject: ['slots']` and mounts:
 *   1. `main` panel (`key: 'dsh-question-flow'`) rendering the same-origin `/dsh-question-flow/board` canvas iframe.
 *   2. `settings.section` (`id: 'dsh-question-flow'`, `order: 35`) compact Light Mode launcher card.
 *   3. `plugins.detail.actions` quick-open button on this plugin's detail page.
 */
window.__ModuleLoader__.load({
  id: 'dsh-question-flow',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const PACKAGE_NAME = 'dsh-question-flow';
    const PANEL_ID = 'dsh-question-flow';
    const BOARD_URL = '/dsh-question-flow/board';

    function BoardPanel() {
      return h(
        'div',
        {
          style: {
            width: '100%',
            height: '100%',
            minHeight: 'calc(100vh - 56px)',
            background: '#f6f8fc',
            display: 'flex',
            flexDirection: 'column',
          },
        },
        h('iframe', {
          src: BOARD_URL,
          title: 'QuestionFlow 分支对话画布',
          style: {
            width: '100%',
            height: '100%',
            flex: 1,
            border: '0',
            background: '#f6f8fc',
          },
        }),
      );
    }

    function SettingsCard() {
      return h(
        'div',
        {
          style: {
            padding: '16px 18px',
            background: '#ffffff',
            border: '1px solid #dce3f0',
            borderRadius: '10px',
            color: '#161c2d',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            maxWidth: '720px',
          },
        },
        h(
          'div',
          { style: { fontSize: '15px', fontWeight: 700 } },
          'QuestionFlow 分支对话画布',
        ),
        h(
          'div',
          { style: { fontSize: '13.5px', color: '#4b5563', lineHeight: 1.6 } },
          '主线自动划考点、旁路小节点复用上文追问、右键画圈套索合并回主线。支持「制图 / 硬边」双亮色主题与「拓扑 / 星图 / 多栏」三种交互视图。数据独立保存在 ~/.dsh/dsh-question-flow/。',
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          h(
            'a',
            {
              href: BOARD_URL,
              target: '_blank',
              rel: 'noopener',
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                height: '32px',
                padding: '0 14px',
                background: '#1d4ed8',
                color: '#ffffff',
                borderRadius: '7px',
                fontSize: '13px',
                fontWeight: 600,
                textDecoration: 'none',
              },
            },
            '新窗口打开画布',
          ),
        ),
      );
    }

    return {
      name: PACKAGE_NAME,
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx && ctx.slots;
        if (slots && typeof slots.inject === 'function') {
          slots.inject('settings.section', () =>
            slots.register(
              { name: 'settings.section', id: PANEL_ID, order: 35, label: 'QuestionFlow' },
              () => h(SettingsCard, null),
            ),
          );
        }

        if (ctx && typeof ctx.inject === 'function') {
          ctx.inject(['layout'], (pageCtx) => {
            const pageSlots = pageCtx && pageCtx.slots;
            const layout = pageCtx && pageCtx.layout;
            if (!pageSlots || !layout) return;

            pageSlots.inject('main', () =>
              pageSlots.register({ name: 'main', key: PANEL_ID }, () => h(BoardPanel, null)),
            );

            pageSlots.inject('plugins.detail.actions', () =>
              pageSlots.register(
                {
                  name: 'plugins.detail.actions',
                  id: 'dsh-question-flow-open',
                  order: 20,
                  inject: () => ({
                    packageName: PACKAGE_NAME,
                    onOpen: () => layout.selectPanel(PANEL_ID),
                  }),
                },
                (props) => {
                  const subject = props && props.subject;
                  if (!subject) return null;
                  if (subject.kind !== 'bundle' && subject.kind !== 'row') return null;
                  if (subject.pkg && subject.pkg.name !== PACKAGE_NAME) return null;
                  return h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => layout.selectPanel(PANEL_ID),
                      style: {
                        height: '30px',
                        padding: '0 12px',
                        borderRadius: '6px',
                        border: '1px solid #1d4ed8',
                        background: '#eff6ff',
                        color: '#1d4ed8',
                        fontSize: '12.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      },
                    },
                    '打开画布',
                  );
                },
              ),
            );
          });
        }
      },
    };
  },
});
