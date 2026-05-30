# 工作计划

一个本地优先的工作计划工具,帮你把一天要做的事拆解、估时、排进 8:00-17:00,并提供执行建议。

**纯前端,无后端依赖**。可以本地双击 `index.html` 直接用,也可以部署到任何静态托管服务。

## 在线体验

> 部署到 GitHub Pages 后在这里贴你的网址,例如:
> `https://your-username.github.io/work-planner/`

## 怎么用

### 方式一:本地直接打开
双击 `index.html`,浏览器会立即打开,所有功能立刻可用。

### 方式二:部署到 GitHub Pages
看本文末尾「部署到 GitHub Pages」一节。

数据保存在浏览器的 `localStorage` 里,刷新或关闭后再打开都还在。**每个用户的数据互相独立**。

## 核心功能

### 智能排程(支持 AI)
点右上角「智能排程」,在弹窗里写下今天要做的事(自然语言):

```
上午 10 点开产品评审会,重点是 Q4 规划。
下午集中处理一批客户邮件。
还要修一个紧急的登录 bug。
```

系统会自动:
- 识别每件独立的事,提炼出精炼标题
- 识别时间锚点("10 点"会被锁定)、优先级("紧急/重点")、批量提示("一批")
- 给复杂任务自动拆子步骤
- 按工作时段(8:00-17:00)排好时间线,跳过午休

启用 AI 后,效果会显著提升(具体见下方「启用 AI」)。

### 任务建议(右侧抽屉)
点击任意任务卡片,右侧滑出建议抽屉:
- **思路建议**:这件事的攻克思路
- **效率技巧**:具体的工具、命令、方法
- **容易踩的坑**:常见陷阱
- **完成标准**:做完了的可验证标志

启用 AI 后,这些建议会针对具体任务现写,而不是套模板。每条建议旁边的方框可勾选,当 checklist 用。

### 视图
- **今日计划**:双视图切换(时间线 / 分组),正在进行的任务高亮
- **本周视图**:7 天网格,规划一周节奏
- **所有任务**:搜索、筛选、批量删除(右上角「选择」)
- **项目管理**:把任务归类到项目
- **进度统计**:完成率、近 14 天柱图、项目分布

### 其他
- **快速添加**:今日计划页顶部输入框,回车即加
- **生成日报**:右上角「生成日报」按钮,一键自动生成完整结构化日报,可复制或下载 `.md`
- **批量操作**:全选 / 部分选 / 批量改完成状态 / 批量删除
- **连续打卡**:左下角显示连续天数

## 启用 AI(强烈推荐)

不启用 AI 时用本地规则,够用但比较通用。启用后智能排程和建议会显著变聪明。

### 启用步骤
1. 点侧边栏「设置」按钮
2. 打开「启用 AI」开关
3. 选服务商(下拉菜单):
   - **Kimi (Moonshot)** —— 中文友好,推荐用 `moonshot-v1-8k` 模型
   - **DeepSeek** —— 价格最便宜,中文很强
   - **Anthropic Claude**
   - **OpenAI**
   - **自定义**(任何兼容 OpenAI API 的服务)
4. 去对应平台注册账号、生成 API Key:
   - DeepSeek: https://platform.deepseek.com
   - Kimi: https://platform.moonshot.cn
   - OpenAI: https://platform.openai.com
   - Anthropic: https://console.anthropic.com
5. 把 key 粘进设置面板,点「测试连接」验证
6. 保存即可

### 隐私
- API Key 仅存在你浏览器的 `localStorage`,不会上传任何服务器
- 任务和项目数据也都是本地存储
- 调用 AI 时直接从浏览器请求服务商 API

### 费用估算
按一天用 5-10 次智能排程 + 10-20 次抽屉建议:
- DeepSeek: 月费 ¥1-3
- Kimi (8k 档): 月费 ¥3-10
- OpenAI gpt-4o-mini: 月费 ¥3-8
- Claude Sonnet: 月费 ¥10-30

启用「24 小时缓存」可大幅降低费用(同任务不重复调用)。

## 数据迁移

数据存在 localStorage,迁移时打开浏览器控制台执行:

```js
// 导出
copy(localStorage.getItem("work-planner-data-v1"));

// 在新设备粘贴
localStorage.setItem("work-planner-data-v1", "<粘贴内容>");
```

## 部署到 GitHub Pages

### 一次性准备
1. 注册 [GitHub 账号](https://github.com/signup)
2. 装 [Git for Windows](https://git-scm.com/download/win)(一路下一步默认安装)
3. 在 GitHub 创建一个新仓库,**取名 `work-planner`**(public),**不要勾选** Initialize with README

### 推送代码
在项目目录下打开 PowerShell,依次运行:

```powershell
# 配置 git 身份(首次)
git config --global user.name "你的名字"
git config --global user.email "你的邮箱"

# 初始化仓库并推送
git init
git add .
git commit -m "初始版本"
git branch -M main
git remote add origin https://github.com/你的用户名/work-planner.git
git push -u origin main
```

第一次推送会让你登录 GitHub。

### 启用 Pages
1. 进入 GitHub 上的仓库页面
2. 点 **Settings** → 左侧 **Pages**
3. **Source** 选 `Deploy from a branch`
4. **Branch** 选 `main`,文件夹选 `/ (root)`
5. 点 **Save**
6. 等 1-2 分钟,刷新这个页面会出现 `Your site is live at https://你的用户名.github.io/work-planner/`

把这个网址发给任何人,他们都能立刻使用。

### 后续更新
代码改动后,在项目目录运行:
```powershell
git add .
git commit -m "更新说明"
git push
```
GitHub Pages 几分钟内会自动刷新。

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `index.html` | 页面结构 |
| `styles.css` | 样式 |
| `app.js` | 应用逻辑(状态管理、渲染、事件、AI 集成) |
| `README.md` | 本文档 |
