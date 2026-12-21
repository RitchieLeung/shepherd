// The DSH web loader executes this file directly. The board lives on the same
// origin, so no login link or session token is handed to React or the frame.
window.__ModuleLoader__.load({
  id: 'dsh-plugin-shepherd',
  factory(require) {
    const { createElement: h } = require('react')
    function Icon({ size = 16 } = {}) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('path', {
          d: 'M6 9a3 3 0 0 1 2-5 4.5 4.5 0 0 1 8 0 3 3 0 0 1 2 5M6 9c-5-2-6 5 0 5M18 9c5-2 6 5 0 5M6 9v5a6 7 0 0 0 12 0V9M9.5 12v1m5-1v1m-4 3 1.5 1 1.5-1',
        }),
      )
    }
    function Panel() {
      return h('iframe', {
        src: '/shepherd/',
        title: 'Shepherd 牧羊人',
        referrerPolicy: 'no-referrer',
        style: {
          display: 'block',
          width: '100%',
          height: '100%',
          minHeight: 0,
          flex: '1 1 auto',
          border: 0,
          background: '#fff',
        },
      })
    }
    function apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: 'shepherd',
            label: () => '牧羊人',
            order: 45,
          },
          Icon,
        ),
      )
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'shepherd' }, Panel))
    }
    return { inject: ['slots'], apply }
  },
})
