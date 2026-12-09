// Hermes Grid: the desktop half. Built into hermes-grid/desktop/plugin.js by build.sh; edit this file, not the bundle.
import { PALETTE_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, host } from '@hermes/plugin-sdk'
import { useEffect, useRef, useState } from 'react'
import { jsx } from 'react/jsx-runtime'
import { mountCity } from '../public/city.js'

const ROUTE = '/grid'

function GridPage({ ctx }) {
  const ref = useRef(null)
  // a lost graphics context remounts the city instead of reloading the app
  const [generation, setGeneration] = useState(0)

  useEffect(() => mountCity(ref.current, {
    state: () => ctx.rest('/state'),
    trees: () => ctx.rest('/trees'),
    replay: hours => ctx.rest('/replay?hours=' + hours, { timeoutMs: 30000 }),
    onContextLost: () => setGeneration(n => n + 1)
  }), [ctx, generation])

  return jsx('div', { ref, style: { position: 'relative', width: '100%', height: '100%', minHeight: '320px', overflow: 'hidden' } })
}

export default {
  id: 'hermes-grid',
  name: 'Hermes Grid',
  register(ctx) {
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: ROUTE }, render: () => jsx(GridPage, { ctx }) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: ROUTE, label: 'Grid', codicon: 'globe' } },
      { id: 'open', area: PALETTE_AREA, data: { id: 'hermes-grid.open', label: 'Open Hermes Grid', keywords: ['grid', 'city', 'agents', 'kanban', 'tron'], run: () => host.navigate(ROUTE) } }
    ])
  }
}
