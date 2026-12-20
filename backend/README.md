<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).

## Cuộc gọi thoại và video 1-1

Veltra đã có cuộc gọi WebRTC cho hai người là bạn bè trong cuộc trò chuyện
trực tiếp. Redis lưu trạng thái cuộc gọi, Socket.IO truyền tín hiệu và media
được chuyển tiếp qua TURN của Metered; cuộc gọi nhóm chưa được hỗ trợ.

Để bật cuộc gọi, cấu hình các biến sau trong `backend/.env` (không đưa khóa
hoặc token vào mã nguồn):

```dotenv
MONGODB_URL=<mongodb-connection-string>
REDIS_URL=redis://localhost:6379
JWT_SECRET=<jwt-secret>
METERED_DOMAIN=<app>.metered.live
METERED_API_KEY=<metered-api-key>
FRONTEND_URL=<frontend-origin>
```

Lấy domain ứng dụng và API key trong trang quản lý Metered (TURN Server).
Backend gọi `https://<METERED_DOMAIN>/api/v1/turn/credentials?apiKey=…` mỗi
lần một bên vào cuộc gọi (timeout 5 giây); API key không bao giờ gửi xuống
trình duyệt. Nếu thiếu cấu hình hoặc Metered không phản hồi, yêu cầu gọi trả
lỗi 503. Hiện chưa có cơ chế làm mới thông tin TURN trong lúc đang gọi.

Hẹn giờ cuộc gọi (đổ chuông 45 giây, chờ vào lại 30 giây) được lưu cả trong
Redis (`call:deadlines`), nên khi backend khởi động lại hoặc một instance bị
tắt, instance còn lại vẫn kết thúc cuộc gọi và lưu bản ghi. Một bên không gửi
`call:join` trong 75 giây được coi là đã rời cuộc gọi.

Ở frontend, cấu hình `NEXT_PUBLIC_API_URL` theo `frontend/.env.example`;
đảm bảo proxy cho phép Socket.IO/WebSocket. Chạy backend và frontend sau khi
MongoDB và Redis đã sẵn sàng. Truy cập frontend qua HTTPS hoặc `localhost`:
trình duyệt không cấp quyền camera/micro trên HTTP thông thường.

Kiểm tra bằng hai tài khoản đã kết bạn trên hai trình duyệt hoặc thiết bị:
mở cuộc trò chuyện trực tiếp, chọn **Gọi video**, cho phép camera và micro ở
cả hai phía, rồi trả lời. Có thể tắt/bật camera hoặc micro và kết thúc cuộc gọi.
Nếu camera không mở được, cuộc gọi tiếp tục chỉ có tiếng và hiển thị thông báo.
Người dùng chọn nhạc chuông cuộc gọi đến trong **Cài đặt → Thông báo**
(lưu trên server, đồng bộ mọi thiết bị).
Các mạng phải cho phép kết nối tới máy chủ TURN của Metered.
