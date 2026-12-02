import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'

const app = createApp(App)
app.mount('#app')
;(window as unknown as { __VF_VIEWER_APP_UNMOUNT__?: () => void }).__VF_VIEWER_APP_UNMOUNT__ = () => {
  app.unmount()
}
