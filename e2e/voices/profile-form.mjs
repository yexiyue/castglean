export async function openVoiceProfile(page) {
  const trigger = page.getByRole("button", { name: "声音画像", exact: true });
  if (await trigger.getAttribute("aria-expanded") !== "true") {
    await trigger.click();
  }
}
