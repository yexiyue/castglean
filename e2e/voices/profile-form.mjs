export async function openVoiceProfile(page) {
  const summary = page.locator("summary").filter({ hasText: /^声音画像$/ });
  if (!(await summary.evaluate((element) => element.parentElement.open))) {
    await summary.click();
  }
}
