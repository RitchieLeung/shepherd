const form = document.querySelector('form')
const input = form.querySelector('input')
const submit = form.querySelector('button')
const error = form.querySelector('[role=alert]')
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (submit.disabled) return
  submit.disabled = true
  error.textContent = ''
  try {
    const response = await fetch('api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shepherd': '1' },
      body: JSON.stringify({ code: input.value }),
    })
    const result = await response.json()
    if (response.ok && result.ok) {
      input.value = ''
      return location.reload()
    }
    error.textContent = result.error || '配对失败，请重试'
    input.select()
  } catch {
    error.textContent = '连接失败，请检查网络后重试'
  } finally {
    submit.disabled = false
  }
})
