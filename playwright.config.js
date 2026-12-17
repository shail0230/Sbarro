const {defineConfig,devices}=require('@playwright/test');
module.exports=defineConfig({
  testDir:'./tests/browser',
  fullyParallel:false,
  retries:0,
  workers:2,
  reporter:'list',
  timeout:30000,
  use:{baseURL:'https://localhost:3278',ignoreHTTPSErrors:true,trace:'retain-on-failure',screenshot:'only-on-failure'},
  projects:[
    {name:'chromium-desktop',use:{...devices['Desktop Chrome']}},
    {name:'chromium-mobile-360',use:{...devices['Pixel 7'],viewport:{width:360,height:640}}},
    {name:'chromium-mobile-390',use:{browserName:'chromium',viewport:{width:390,height:844},isMobile:true,hasTouch:true}},
    {name:'chromium-tablet-768',use:{browserName:'chromium',viewport:{width:768,height:1024}}},
    {name:'firefox-desktop',use:{...devices['Desktop Firefox']}},
    {name:'webkit-desktop',use:{...devices['Desktop Safari']}}
  ],
});
