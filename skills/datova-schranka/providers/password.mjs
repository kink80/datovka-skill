// Datovka's own username + password login (no NIA).
// UNTESTED: written from the login form's markup (#Ecom_User_ID, #Ecom_Password). Accounts with an extra
// step (SMS code, Mobilní klíč) will stop on that page — login fails with the page text, extend from there.
export const env = ['ISDS_USER', 'ISDS_PASS'];
export const start = 'https://www.datovka.gov.cz/as/login?type=captcha&uri=https%3A%2F%2Fwww.datovka.gov.cz%2Fportal%2FISDS%2F';

export async function login(page, { env }) {
  await page.type('#Ecom_User_ID', env.ISDS_USER);
  await page.type('#Ecom_Password', env.ISDS_PASS);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load', timeout: 30_000 }),
    page.click('#IDPLogin button[type=submit]'),
  ]);
}
