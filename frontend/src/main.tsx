import React from 'react'
import ReactDOM from 'react-dom/client'
import { App as AntApplication, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { MotionConfig } from 'motion/react'
import App from './App'
import { portalAudience } from './lib/portal-entry'
import { RenderFailureBoundary } from './components/render-failure-boundary'
import 'antd/dist/reset.css'
import './index.css'
import './workspace-theme.css'
import './components/dashboard-charts.css'
import './management.css'
import './legacy-customer.css'

if (portalAudience(location.pathname) === 'field') {
  for (const [rel, href] of [['manifest', '/field.webmanifest'], ['apple-touch-icon', '/field-192.png']]) {
    const link = document.createElement('link')
    link.rel = rel
    link.href = href
    document.head.append(link)
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RenderFailureBoundary>
    <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#1f6feb', colorError: '#c7463c', colorWarning: '#b7791f', borderRadius: 8, fontSize: 14, controlHeight: 38, fontFamily: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif' }, components: { Table: { cellPaddingBlock: 10, cellPaddingInline: 12 }, Drawer: { paddingLG: 20 } } }}>
      <AntApplication><MotionConfig reducedMotion="user"><App/></MotionConfig></AntApplication>
    </ConfigProvider>
    </RenderFailureBoundary>
  </React.StrictMode>,
)
