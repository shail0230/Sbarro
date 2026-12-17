const {test,expect}=require('@playwright/test');

for(const source of ['ebill','qr']) test(`complete ${source} customer journey and retain result after refresh`,async({page},testInfo)=>{
  const projectIndex=['chromium-desktop','chromium-mobile-360','chromium-mobile-390','chromium-tablet-768','firefox-desktop','webkit-desktop'].indexOf(testInfo.project.name);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/?src='+source);
  await expect(page.getByRole('heading',{name:'Win an offer'})).toBeVisible();
  expect(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(250, 245, 237)');
  expect(await page.locator('.brand img').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
  expect(await page.locator('.brand').evaluate(el=>getComputedStyle(el).overflow)).toBe('visible');
  await expect(page.locator('#captcha')).toHaveCount(0);
  await expect(page.locator('#terms-text')).toHaveText('Kindly redeem this offer by 2027-01-03.');
  await page.getByLabel('Full name').fill('Browser QA');
  await page.getByLabel('Mobile number').fill(String(9876543000+projectIndex*10+(source==='ebill'?1:2)));
  await page.getByLabel('Email address').fill(source+'@example.test');
  await page.getByRole('button',{name:/Get OTP/}).click();
  await expect(page.getByRole('heading',{name:'Verify your number'})).toBeVisible();
  await page.getByLabel('6-digit OTP').fill('123456');
  await page.getByRole('button',{name:/Verify & continue/}).click();
  await expect(page).toHaveURL(/\/wheel$/);
  await expect(page.locator('#spin')).toBeEnabled();
  const wheelLabels=await page.locator('#wheel-disc text').evaluateAll(nodes=>nodes.map(node=>[...node.querySelectorAll('tspan')].map(line=>line.textContent).join(' ')));
  expect(wheelLabels).toContain('Flat 10% OFF on your Next order');
  expect(wheelLabels).toContain('Get A Free Any Panino Primo Melt or NY Style Any Slice');
  if(testInfo.project.name.startsWith('chromium-mobile')) {
    const fontSizes=await page.locator('#wheel-disc text').evaluateAll(nodes=>nodes.map(node=>Number(node.getAttribute('font-size'))));
    expect(Math.min(...fontSizes)).toBeGreaterThanOrEqual(13);
  }
  await page.locator('#spin').click();
  await expect(page.locator('#win-dialog')).toBeVisible();
  await expect(page.locator('#win-code')).not.toBeEmpty();
  await expect(page.locator('#wa-note')).toHaveText('We have also sent this code to your WhatsApp.');
  const firstCode=await page.locator('#win-code').textContent();
  if(testInfo.project.name.startsWith('chromium-mobile')){
    await page.context().grantPermissions(['clipboard-read','clipboard-write']);
    await page.locator('#copy').click();
    await expect(page.evaluate(()=>navigator.clipboard.readText())).resolves.toBe(firstCode);
  }
  await page.reload();
  await expect(page.locator('#win-dialog')).toBeVisible();
  await expect(page.locator('#win-code')).toHaveText(firstCode);
  const retainedLabels=await page.locator('#wheel-disc text').evaluateAll(nodes=>nodes.map(node=>[...node.querySelectorAll('tspan')].map(line=>line.textContent).join(' ')));
  expect(retainedLabels).toContain('Flat 10% OFF on your Next order');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});

test('offline OTP request shows a recoverable connection error',async({page})=>{
  await page.goto('/?src=qr');
  await page.getByLabel('Full name').fill('Offline QA');
  await page.getByLabel('Mobile number').fill('9876543999');
  await page.getByLabel('Email address').fill('offline@example.test');
  await page.context().setOffline(true);
  await page.getByRole('button',{name:/Get OTP/}).click();
  await expect(page.locator('#network-error')).toContainText('Connection failed');
  await page.context().setOffline(false);
});

test('entry form labels and validation are keyboard accessible',async({page})=>{
  page.on('pageerror',error=>console.error('browser page error:',error.message));
  page.on('console',message=>{if(message.type()==='error')console.error('browser console error:',message.text());});
  page.on('requestfailed',request=>console.error('browser request failed:',request.url(),request.failure()?.errorText));
  page.on('response',response=>{if(response.status()>=400)console.error('browser HTTP error:',response.status(),response.url());});
  await page.goto('/?src=qr');
  await expect(page.locator('#terms-text')).toContainText('2027-01-03');
  await expect(page.getByLabel('Full name')).toBeVisible();
  await page.getByLabel('Full name').fill('QA');
  await page.getByLabel('Mobile number').fill('123');
  await page.getByLabel('Email address').fill('bad');
  await page.getByRole('button',{name:/Get OTP/}).click();
  await expect(page.locator('#mobile-error')).toHaveText('Please enter a valid 10-digit mobile number.');
  await expect(page.locator('#email-error')).toHaveText('Please enter a valid email address.');
  await expect(page.locator('#mobile')).toBeFocused();
});
