import { MailMessage, escapeHtml } from './mail.service';

// Vietnamese transactional mails. Plain text + a minimal HTML version (no images, no tracking).

const layout = (title: string, body: string) =>
  `<!doctype html><html lang="vi"><body style="margin:0;padding:24px;background:#f4f4f7;font-family:Arial,Helvetica,sans-serif;color:#1f2937">` +
  `<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px">` +
  `<h1 style="margin:0 0 16px;font-size:20px;color:#4f46e5">VELTRA</h1>` +
  `<h2 style="margin:0 0 12px;font-size:16px">${title}</h2>${body}` +
  `<p style="margin:24px 0 0;font-size:12px;color:#6b7280">Nếu không phải bạn yêu cầu, hãy bỏ qua email này.</p>` +
  `</div></body></html>`;

const codeBlock = (code: string) =>
  `<p style="margin:16px 0;font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>`;

export type CodePurpose = 'login' | 'enable' | 'disable' | 'password';

const CODE_TITLE: Record<CodePurpose, string> = {
  login: 'Mã đăng nhập Veltra',
  enable: 'Mã bật xác thực 2 bước',
  disable: 'Mã tắt xác thực 2 bước',
  password: 'Mã đổi mật khẩu Veltra',
};

const CODE_LEAD: Record<CodePurpose, string> = {
  login:
    'Có người vừa đăng nhập vào tài khoản của bạn bằng đúng mật khẩu. Nhập mã sau để hoàn tất đăng nhập:',
  enable: 'Nhập mã sau để bật xác thực 2 bước qua email:',
  disable: 'Nhập mã sau để tắt xác thực 2 bước:',
  password: 'Nhập mã sau để đặt mật khẩu mới:',
};

export function codeMail(
  to: string,
  username: string,
  purpose: CodePurpose,
  code: string,
  minutes: number,
): MailMessage {
  const title = CODE_TITLE[purpose];
  const lead = CODE_LEAD[purpose];
  const warning =
    purpose === 'login'
      ? 'Nếu không phải bạn đăng nhập, mật khẩu của bạn đã bị lộ: hãy đổi mật khẩu ngay.'
      : 'Đừng đưa mã này cho bất kỳ ai, kể cả người tự nhận là Veltra.';
  return {
    to,
    subject: `${title}: ${code}`,
    text: `Chào ${username},\n\n${lead}\n\n${code}\n\nMã có hiệu lực ${minutes} phút. ${warning}`,
    html: layout(
      title,
      `<p style="margin:0">Chào <b>${escapeHtml(username)}</b>,</p>` +
        `<p>${lead}</p>${codeBlock(code)}` +
        `<p style="font-size:13px;color:#4b5563">Mã có hiệu lực ${minutes} phút. ${warning}</p>`,
    ),
  };
}

export function verifyEmailMail(
  to: string,
  username: string,
  link: string,
  hours: number,
): MailMessage {
  const title = 'Xác thực email Veltra';
  return {
    to,
    subject: title,
    text: `Chào ${username},\n\nMở liên kết sau để xác thực email cho tài khoản Veltra của bạn:\n\n${link}\n\nLiên kết có hiệu lực ${hours} giờ.`,
    html: layout(
      title,
      `<p style="margin:0">Chào <b>${escapeHtml(username)}</b>,</p>` +
        `<p>Bấm nút dưới đây để xác thực email cho tài khoản Veltra của bạn:</p>` +
        `<p style="margin:20px 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#4f46e5;color:#ffffff;border-radius:8px;text-decoration:none;font-weight:bold">Xác thực email</a></p>` +
        `<p style="font-size:13px;color:#4b5563">Liên kết có hiệu lực ${hours} giờ. Nếu nút không bấm được, mở địa chỉ sau:<br><span style="word-break:break-all">${escapeHtml(link)}</span></p>`,
    ),
  };
}
