// Česká spořitelna bank identity, via NIA (Identita občana).
// Flow: username → day + month of birth → confirm in the George app.
export const env = ['CS_USER', 'CS_DOB'];
export const nia = 'Česká spořitelna';

export async function login(page, { env, event, clickText }) {
  const dob = env.CS_DOB.match(/^(\d{1,2})\.\s*(\d{1,2})\./);
  if (!dob) throw new Error('CS_DOB must look like DD.MM.YYYY');

  await page.waitForSelector('input[type=text]', { timeout: 30_000 });
  await page.click('#footer_tc_privacy_button_2').catch(() => {}); // cookie banner: only necessary cookies
  await page.type('input[type=text]', env.CS_USER);
  await clickText(page, 'Pokračovat');

  // Second screen: day (text, max 2 digits) + month (<select>, values "01".."12"). No year.
  await page.waitForSelector('select', { timeout: 30_000 });
  await page.type('input[type=text]', String(+dob[1]));
  await page.select('select', dob[2].padStart(2, '0'));
  await clickText(page, 'Pokračovat');

  const res = await page.waitForFunction(() => {
    const t = document.body.innerText;
    return t.match(/ID přihlášení:\s*(\S+)/)?.[1] || (/není platné/.test(t) && 'INVALID');
  }, { timeout: 30_000 });
  const loginId = await res.jsonValue();
  // Stop on a rejected date: repeated bad attempts can lock the ČS login.
  if (loginId === 'INVALID') throw new Error('Česká spořitelna rejected the date of birth — check CS_DOB');
  event('APPROVE', { app: 'George', loginId, message: 'Confirm the login in George on your phone' });
}
