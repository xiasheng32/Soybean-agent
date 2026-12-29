const form = document.querySelector('form');
const input = document.getElementById('code');
const error = document.getElementById('error');
const submit = form.querySelector('button');
form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = '正在验证…';
  error.textContent = '';
  try {
    const response = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({code: input.value}),
    });
    const data = await response.json();
    if (response.ok && data.ok) {
      input.value = '';
      submit.textContent = '正在进入对话…';
      location.replace('/');
      return;
    }
    error.textContent = data.error || '验证失败，请重试。';
  } catch {
    error.textContent = '连接失败，请检查网络后重试。';
  }
  input.focus();
  input.select();
  submit.disabled = false;
  submit.textContent = '进入对话';
};
