// Keep the full-size image link usable when native dialogs are unavailable.
const viewer = document.createElement('dialog');
if (typeof viewer.showModal === 'function') {
  viewer.className = 'image-viewer';
  const picture = document.createElement('img');
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = '×';
  viewer.append(picture, closeButton);
  document.body.append(viewer);

  document.querySelectorAll('a[data-preview]').forEach(link => link.setAttribute('aria-haspopup', 'dialog'));
  document.addEventListener('click', event => {
    const link = event.target.closest('a[data-preview]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const russian = document.documentElement.lang === 'ru';
    closeButton.setAttribute('aria-label', russian ? 'Закрыть' : 'Close');
    viewer.setAttribute('aria-label', russian ? 'Просмотр изображения' : 'Image preview');
    picture.alt = link.querySelector('img').alt;
    picture.src = link.href;
    viewer.showModal();
    closeButton.focus({ preventScroll: true });
  });
  closeButton.addEventListener('click', () => viewer.close());
  viewer.addEventListener('click', event => {
    if (event.target === viewer) viewer.close();
  });
}
