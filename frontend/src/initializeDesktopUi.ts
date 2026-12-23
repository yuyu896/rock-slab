import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import type { App } from 'vue'
import 'element-plus/dist/index.css'

/** Desktop routes rely on globally registered Element Plus components. */
export function installDesktopUi(app: App) {
  app.use(ElementPlus, { locale: zhCn })
}
