document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.dataset.confirm) {
    return;
  }
  if (!window.confirm(form.dataset.confirm)) {
    event.preventDefault();
  }
});

document.querySelectorAll('.toast').forEach((toast) => {
  const dismiss = () => {
    toast.classList.add('toast-dismissed');
    window.setTimeout(() => toast.remove(), 220);
  };
  const closeButton = toast.querySelector('.toast-close');
  closeButton?.addEventListener('click', dismiss);
  window.setTimeout(dismiss, toast.classList.contains('toast-error') ? 9000 : 6000);
});
