# 叔蘋奖学金得奖信息查询系统

![项目截图](./assets/Screenshot.webp) 

## 项目概述
- [项目源于KangningYuan，详情请点击了解](https://github.com/kangningyuan/scholarship-query)

这是fork自Kangning的GithubPage的一个项目。

为了便于中国大陆尤其是处于移动运营商网络覆盖下的用户访问，我们将当前的Github-Page页使用![Netlify](https://img.shields.io/badge/Netlify-00C7B7?logo=netlify&logoColor=white)托管部署，经过测试能够覆盖绝大部分用户。

- [直连访问github.io](https://shuping1939.github.io/scholarship-query/)
- [托管访问netlify.app](https://shuping-scholarship-query.netlify.app/)

本查询系统支持通过学号、姓名、拼音及学校等多条件实时检索叔蘋同学的获奖信息。数据采用分片加载机制，具备响应式设计和友好的移动端体验。


## 技术栈
![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?logo=css3&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)
![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-222222?logo=githubpages)

## 数据更新 🔄

数据维护流程不变：只修改 `data/chunk_*.json`。

推送后 GitHub Action 会自动：

1. 从 `data/` 生成 `data_v2/`（瘦身 + 去缩进 + 重新切片）；
2. 生成 `data_v2/manifest.json`（size / records / sha256）；
3. 打不可变 tag，并用该 tag 从 CDN 拉取全部分片做 SHA-256 冒烟校验；
4. 尝试 purge jsDelivr 缓存，并轮询各 CDN 的 `@main` manifest：
   在窗口内（默认 3 分钟）全部刷新即成功；超时只输出 warning、不报红
   （发布本身已成功；jsDelivr 分支缓存最长 12 小时）。

需要手动全量刷新 CDN 时：Actions → **Build data v2** → **Run workflow**（选择 `main` 分支），
可调整等待分钟数；即使 `data/` 无变化，也会执行刷新与传播验证。
非 `main` 分支只能构建/预览，发布步骤会主动拒绝，避免把测试分支的提交推入 `main`。

Web 端优先读取同源 `data_v2/`，外部 CDN 仅做兜底；小程序端按 manifest 从
18 个数据域名加载（jsDelivr 边缘、raw 前缀代理、githack / statically）。
契约见 `docs/data-contract.md`。



## 联系 📞
> 🙇‍♂️: 袁康宁 -- 上海叔蘋同学会IT组  
> 💻：[KangningYuan](https://github.com/kangningyuan)  
> 📧: yuankangning@outlook.com
> 
> 🙇‍♂️: 金清扬 -- 上海叔蘋同学会IT组  
> 💻：[QingyangJin](https://github.com/DonkeyKing01)  
> 📧: qingyang.jin@outlook.com