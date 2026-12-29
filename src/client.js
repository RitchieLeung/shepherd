window.__ModuleLoader__.load({
  id: 'dsh-plugin-shepherd-live',
  factory(require) {
    const h = require('react').createElement
    function Icon({ size = 18 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          stroke: 'currentColor',
          fill: 'none',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('rect', { x: 2.5, y: 4, width: 19, height: 16, rx: 4 }),
        h('path', { d: 'M7 9l3 3-3 3m6 0h4' }),
      )
    }
    function Panel() {
      // The DS Bot skin can keep its desktop rail fixed above a narrow panel.
      // This style exists only for this panel's mounted lifetime.
      return h(
        require('react').Fragment,
        null,
        h(
          'style',
          null,
          '@media(max-width:768px){body:has(iframe[title="Shepherd Live"]) .bt-leftcol[data-left="rail"]{display:none}}',
        ),
        h('iframe', {
          title: 'Shepherd Live',
          src: '/api/shepherd-live/panel',
          style: {
            border: 0,
            width: '100%',
            height: '100%',
            display: 'block',
            flex: 1,
            minWidth: 0,
            minHeight: 0,
          },
        }),
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'shepherd-live', label: () => '牧羊人 Live', order: 49 },
            Icon,
          ),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'shepherd-live' }, Panel))
      },
    }
  },
})
