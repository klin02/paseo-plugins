// Gemini uses these custom elements and swaps its send button to `.stop` while generating.
// Sources: dlqn/gemini-markdown-exporter@4bc99f3 and hyukjunlim/ttokttok-pet@0a22bbe.
export const geminiProbe = String.raw`
  const stopSelector = '.send-button.stop, button[aria-label*="Stop response"], button[aria-label*="Stop generating"], button[aria-label="停止回答"], button[aria-label="停止生成"], button[aria-label="停止回應"], button[aria-label="대답 생성 중지"]';
  const sendSelector = '.send-button:not(.stop), button[aria-label="Send message"], button[aria-label="Send prompt"], button[aria-label="发送"], button[aria-label="发送提示"]';
  const composerSelector = 'rich-textarea [contenteditable="true"], rich-textarea .ql-editor, textarea, [role="textbox"]';
  const alertSelector = '[role="alert"]';
  function readMessages() {
    const messages = Array.from(document.querySelectorAll('user-query, model-response'));
    let userIndex = -1;
    for (let index = 0; index < messages.length; index++) {
      if (messages[index].tagName.toLowerCase() === 'user-query') userIndex = index;
    }
    const user = userIndex >= 0 ? messages[userIndex] : undefined;
    const answer = user ? messages.slice(userIndex + 1)
      .filter(element => element.tagName.toLowerCase() === 'model-response').at(-1) : undefined;
    const messageId = element => element?.getAttribute('data-message-id')
      || element?.getAttribute('data-response-id') || element?.getAttribute('data-query-id')
      || element?.getAttribute('id') || '';
    // Loading/thinking and action controls live outside message-content and must not become answers.
    const answerText = answer?.querySelector('message-content .markdown-main-panel, message-content .markdown, message-content, .model-response-text')?.textContent || '';
    return { user, answer, messageId, answerText, answerIndex: answer ? messages.indexOf(answer) : -1 };
  }
`;
