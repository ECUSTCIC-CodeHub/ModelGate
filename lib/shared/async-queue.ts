// 进程内串行队列：把任务排在同一条 Promise 链上，前一个结束（成功或失败）后才开始下一个。
//
// 用于「读 -> 改 -> 写」型逻辑。批量接口会并发发起多个请求，两个请求在 await
// 之间交错，后写就会覆盖前写。多进程/多实例部署不在本项目支持范围内（限流、
// 并发租约等状态同样在进程内），因此进程内串行足以消除该竞态。
export function createSerialQueue() {
  let pending: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = pending.then(task, task);
    pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
