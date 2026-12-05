// How much of his life, as he'll feel it, is left. It falls while he watches. The worker says what was left as today started and
// what today takes; how far into today he is, this screen's clock says.
export function countDown(number: HTMLElement) {
  const { left, day } = JSON.parse(number.dataset.felt!) as { left: number; day: number };
  const tick = () => { const now = new Date(), midnight = new Date(now).setHours(0, 0, 0, 0); number.textContent = `${(left - ((now.getTime() - midnight) / 86_400_000) * day).toFixed(8)}%`; };
  tick();
  setInterval(tick, 100);
}
