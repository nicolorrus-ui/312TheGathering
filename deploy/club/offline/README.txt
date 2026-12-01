312TheGathering 本地调试版

启动
先将整个压缩包解压到可写目录。Windows 建议使用短英文路径，例如 C:\Club。
Windows x64 双击 Start-Club.cmd。Linux x64 在解压目录运行 ./start-club.sh。
包内已附 Java 21、Forge、网页、卡牌及印次目录。启动后保持终端窗口打开。
等待默认浏览器打开 http://127.0.0.1:57325/ 。也可以手动输入此地址。
对局由本机 Forge 运行。首次获取缺少的卡图需要联网。按 Ctrl+C 停止服务。

试一局
1. 输入牌手名字，进入 Deck builder。打开 Import decklist，把随包
   offline-demo.txt 的全文粘贴进去，输入套牌名并选择 Save deck。
2. 回到 Duels，将 Opponent 设为 Practice opponent、Format 设为 Modern，
   创建练习房。选择刚保存的套牌，点击 Use deck，再点 Ready。
3. 如需操作双方，使用两个独立的浏览器配置文件，各自进入俱乐部、导入牌表。
   用第一个配置文件创建双人房，第二个用房间码和密码加入。
   测试直播时建房勾选 Live mode，然后在本机打开 Watch live 并选取房间。
4. 默认最多可同时进行 10 场 Forge 对局。启动前可设置环境变量 CLUB_MAX_GAMES
   调整上限。等待中的房间和观众不占用对局名额，三局两胜的比赛在换备期间保留名额。
   日志显示 capacity 时，等有空位后在原房间重新点击 Ready 即可。

Cube 轮抓
在大厅打开 Cube，可使用随包的 Vintage Cube、100 Ornithopters，或在 Customed 上传自定义牌表并改名。
更新预设需要连接 Cube Cobra。选择 4 到 8 人和 Booster Draft 或 Rochester Draft，创建房间后分享邀请。
每人轮抓三包、每包 15 张。轮抓结束后可用 30 分钟组一套至少 40 张的牌。点击基本地并确认会增加所填张数。
所有玩家 Ready 后提前开始比赛。4 人采用单循环，5 到 8 人采用瑞士轮。赛事对局和普通对局共用 Forge 名额。

调试
在浏览器中打开开发者工具可以查看 TypeScript 源码、网络请求和 WebSocket 帧。
终端和 state/club-debug.log 记录启动和对局诊断。Forge 崩溃报告如有生成，
位于 state/retained/forge-crashes/。BUILD.txt 记录源码提交。
浏览器按配置文件和本地地址保存套牌。保持端口不变可在下次打开原牌库。
端口占用时可在启动前设置环境变量 CLUB_PORT。设置 CLUB_NO_BROWSER=1
会保留终端服务，可手动打开地址。CLUB_STATE_DIR 可指定服务端数据目录。

卡牌与图片
搜索和换版使用随包 Forge 数据。显示牌时优先读取本地图包和已缓存的卡图，
缺图时从 Scryfall 获取并保存到 state/card-art/。要一次备齐某套牌的卡图，
在 Deck builder 中打开牌表，点击 Download deck art，可查看主牌和备牌的下载进度。
断网后仍能使用已有卡图和全部对局功能。
暂时取不到图片的印次会显示带规则文字的卡面。自有兼容图包可复制到
web/assets/cards/，保留 index.json 和其中引用的 JPG，然后重启服务、刷新页面。
