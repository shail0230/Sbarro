# Campaign test checklist

- [ ] Submit empty fields and confirm inline errors, including the exact mobile and email messages.
- [ ] Reject short names, digits in names, mobile numbers beginning with 5, and malformed emails.
- [ ] Enter valid details and solve the security question. Confirm the DEV console receives a six-digit OTP.
- [ ] Verify the 30-second resend timer, three-resend limit, wrong-code errors and five-minute expiry.
- [ ] Confirm three incorrect OTP attempts block further verification.
- [ ] Verify a valid OTP and confirm direct access to `/wheel` in a fresh browser redirects to entry.
- [ ] Spin and confirm the wheel lands on the server-selected offer, displays its code and redeem date, and offers copy.
- [ ] Refresh and double-click spin. Confirm the same code is returned and only one inventory row is issued.
- [ ] Re-enter a used number and confirm the existing coupon appears without a new spin.
- [ ] Check mobile layout, keyboard navigation, reduced motion and network failure messages.
- [ ] In admin, preview CSV files with duplicate codes and unknown offers. Import a clean file and check counts and export.
- [ ] End the campaign manually and test the ended screen. Check upcoming dates and exhausted inventory.
- [ ] On staging, verify actual Interakt OTP and coupon delivery, retry behavior and the HTTPS configuration.
