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
3. 打不可变 tag，并尽力 purge jsDelivr manifest 缓存；
4. 从 CDN 的不可变 tag 拉取全部分片做 SHA-256 冒烟校验；
   `@main` manifest 的传播速度受 jsDelivr 分支缓存（最长 12 小时）影响，只告警、不影响发布结论。

Web 端优先读取同源 `data_v2/`，外部 CDN 仅做兜底；小程序端按 manifest 从多域名池加载。
契约见 `docs/data-contract.md`。



## 联系 📞
> 🙇‍♂️: 袁康宁 -- 上海叔蘋同学会IT组  
> 💻：[KangningYuan](https://github.com/kangningyuan)  
> 📧: yuankangning@outlook.com
> 
> 🙇‍♂️: 金清扬 -- 上海叔蘋同学会IT组  
> 💻：[QingyangJin](https://github.com/DonkeyKing01)  
> 📧: qingyang.jin@outlook.com