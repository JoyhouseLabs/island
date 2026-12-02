export class WechatResponseError extends Error {
  constructor(public code: string) {
    super("微信支付暂时未完成请求，请稍后重试或查询订单。");
  }
}
