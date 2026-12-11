const titleInput = document.getElementById('meetingTitle');
const sourceSelect = document.getElementById('audioSource');
const allowBtn = document.getElementById('allowBtn');
const denyBtn = document.getElementById('denyBtn');
const errorBox = document.getElementById('errorBox');

titleInput.value = `Zoom Meeting (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;

denyBtn.addEventListener('click', async () => {
  await window.companionApi.denyRecording();
});

allowBtn.addEventListener('click', async () => {
  allowBtn.disabled = true;
  allowBtn.textContent = 'Starting...';
  errorBox.style.display = 'none';

  try {
    await window.companionApi.allowRecording({
      title: titleInput.value.trim() || 'Zoom Meeting',
      audioSource: sourceSelect.value,
    });
  } catch (err) {
    errorBox.textContent = err.message || 'Could not connect to backend server.';
    errorBox.style.display = 'block';
    allowBtn.disabled = false;
    allowBtn.textContent = 'Allow Recording';
  }
});
