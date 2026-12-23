import { createApp } from 'vue'
import { createPinia } from 'pinia'
/* 标签等宽字体自托管（label-font-robustness）：全端含打印渲染同一字体文件，消除系统字体差异 */
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import '@fontsource/jetbrains-mono/latin-700.css'
import App from './App.vue'
import router from './router'
import { useUserStore } from './store/user'
import { TOKEN_KEY } from './utils/request'
import './styles/variables.css'
import './styles/reset.css'
import './styles/global.css'

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)

let desktopUiInstalled = false
let desktopUiPromise: Promise<void> | undefined
let mobileFeedbackStylesPromise: Promise<void> | undefined

async function installDesktopUi() {
  if (desktopUiInstalled) return
  desktopUiPromise ??= import('./initializeDesktopUi').then(({ installDesktopUi: install }) => {
    install(app)
    desktopUiInstalled = true
  })
  await desktopUiPromise
}

async function loadMobileFeedbackStyles() {
  mobileFeedbackStylesPromise ??= Promise.all([
    import('element-plus/es/components/message/style/css'),
    import('element-plus/es/components/message-box/style/css'),
  ]).then(() => undefined)
  await mobileFeedbackStylesPromise
}

// Install the desktop component library before any desktop layout is rendered.
// A mobile route denied by permissions can fall back to /dashboard, so the
// decision must follow the resolved route instead of the initial URL alone.
router.beforeResolve(async to => {
  if (to.matched.some(record => record.path === '/')) {
    await installDesktopUi()
  } else if (to.path.startsWith('/mobile')) {
    await loadMobileFeedbackStyles()
  }
})
app.use(router)

// 全局错误处理：捕获未处理的组件错误，防止白屏
app.config.errorHandler = (err, instance, info) => {
  console.error('[Rock Slab] Unhandled error:', err)
  console.error('[Rock Slab] Component:', instance?.$options?.name || 'Unknown')
  console.error('[Rock Slab] Info:', info)
  void import('element-plus/es/components/message/index.mjs').then(({ ElMessage }) => {
    ElMessage.error('页面出现异常，请刷新重试')
  })
}

// 初始化用户信息：如果有 token 但没有 profile，则获取用户信息
const userStore = useUserStore()
const token = localStorage.getItem(TOKEN_KEY)
if (token && !userStore.profile) {
  userStore.fetchProfile().catch(() => {
    // 获取失败（token 过期等），清除 token
    localStorage.removeItem(TOKEN_KEY)
  })
}

async function mountApplication() {
  await router.isReady()
  app.mount('#app')
}

void mountApplication()
