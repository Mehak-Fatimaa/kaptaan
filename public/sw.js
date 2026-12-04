self.addEventListener('notificationclick', (event) => {
  const taskId = event.notification.data?.taskId;
  const markDone = event.action === 'done' && taskId;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const appWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (appWindow) {
      if (markDone) appWindow.postMessage({ type: 'kaptaan-timer-done', taskId });
      return appWindow.focus();
    }
    const target = markDone ? `/?timerDone=${encodeURIComponent(taskId)}` : '/';
    return self.clients.openWindow(target);
  })());
});
