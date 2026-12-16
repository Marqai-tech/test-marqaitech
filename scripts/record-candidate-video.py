"""Record the Candidate Portal 'My Profile' walkthrough as video.

Drives: login -> dashboard -> preboarding wizard (steps 1-8) -> submit to HR
-> My Profile page. Uses Playwright native video recording (robust for long
sessions).

Run: python3 scripts/record-candidate-video.py
"""
import os
import shutil
import time
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:3000'
OUT_DIR = '/tmp/videos-pw'
FINAL = '/tmp/videos/videoA-candidate-my-profile.webm'
DOCS = ['/tmp/demo-docs/doc1.pdf', '/tmp/demo-docs/doc2.pdf', '/tmp/demo-docs/doc3.pdf',
        '/tmp/demo-docs/doc4.pdf', '/tmp/demo-docs/doc5.pdf', '/tmp/demo-docs/doc6.pdf']

os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(os.path.dirname(FINAL), exist_ok=True)


def by_label(page, label):
    """Input/select that follows the <label> containing the given text.
    Labels render as: <div><label>Text *</label><input/></div>."""
    inp = page.locator(f'main div:has(>label:has-text("{label}")) > input')
    sel = page.locator(f'main div:has(>label:has-text("{label}")) > select')
    if inp.count():
        return inp.first
    return sel.first


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={'width': 1600, 'height': 900},
            record_video_dir=OUT_DIR,
            record_video_size={'width': 1600, 'height': 900},
        )
        page = context.new_page()
        page.on('pageerror', lambda e: print('PAGEERROR:', str(e)[:200]))
        page.on('crash', lambda: print('PAGE CRASHED'))

        # ─── 1. Login ───
        page.goto(f'{BASE}/candidate-portal/login')
        page.wait_for_load_state('networkidle')
        time.sleep(4)
        email_loc = page.locator('input[type=email], input[placeholder*="example"]').first
        pwd_loc = page.locator('input[type=password]').first
        email_loc.fill('rohan.mehta@e2etest.dev')
        pwd_loc.fill('Candidate@2026')
        time.sleep(1)
        btn = page.get_by_role('button', name='Sign In')
        for attempt in range(3):
            if btn.is_enabled():
                break
            email_loc.fill(''); pwd_loc.fill('')
            time.sleep(1)
            email_loc.fill('rohan.mehta@e2etest.dev'); pwd_loc.fill('Candidate@2026')
            time.sleep(2)
        btn.click()
        page.wait_for_url('**/candidate-portal/home**', timeout=40000)
        time.sleep(3)

        # ─── 2. Open Preboarding wizard ───
        page.get_by_role('link', name='Preboarding', exact=True).click()
        page.wait_for_load_state('networkidle')
        time.sleep(3)
        page.get_by_role('button', name="Let's Get Started").click()
        time.sleep(3)

        # ─── 3. Step 2: Personal Information ───
        by_label(page, 'Middle Name').fill('Kumar')
        page.locator('main input[type=date]').first.fill('1998-05-14')
        by_label(page, 'Gender').select_option('male')
        by_label(page, 'Alternate Mobile').fill('+91 99999 88888')
        by_label(page, 'Nationality').fill('Indian')
        by_label(page, 'Marital Status').select_option('single')
        time.sleep(2)
        page.get_by_role('button', name='Save & Next').click()
        time.sleep(4)

        # ─── 4. Step 3: Address Information ───
        by_label(page, 'Address Line 1').fill('Flat 402, Green Meadows Apartments')
        by_label(page, 'Address Line 2').fill('Near Metro Station')
        by_label(page, 'Country').fill('India')
        by_label(page, 'State').fill('Karnataka')
        by_label(page, 'District / City').fill('Bengaluru')
        by_label(page, 'PIN / Postal Code').fill('560103')
        page.get_by_role('checkbox', name='Same as Permanent Address').check()
        time.sleep(2)
        page.get_by_role('button', name='Save & Next').click()
        time.sleep(4)

        # ─── 5. Step 4: Family & Emergency Contact ───
        by_label(page, 'Contact Person Name').fill('Suresh Mehta')
        by_label(page, 'Relationship').fill('Father')
        by_label(page, 'Mobile Number').fill('+91 98200 12345')
        by_label(page, 'Alternate Number').fill('+91 98200 67890')
        by_label(page, 'Address (optional)').fill('A-12, Shanti Nagar, Pune, Maharashtra - 411001')
        by_label(page, "Father's Name").fill('Ramesh Mehta')
        by_label(page, "Mother's Name").fill('Sunita Mehta')
        time.sleep(2)
        page.get_by_role('button', name='Save & Next').click()
        time.sleep(4)

        # ─── 6. Step 5: Education & Experience ───
        by_label(page, 'Qualification').fill('B.Tech')
        by_label(page, 'Specialization').fill('Computer Science')
        by_label(page, 'Institution Name').fill('Visvesvaraya Technological University')
        by_label(page, 'University / Board').fill('VTU Belagavi')
        by_label(page, 'Start Year').fill('2016')
        by_label(page, 'End Year').fill('2020')
        by_label(page, 'Percentage / CGPA').fill('8.4 CGPA')
        page.get_by_role('button', name='+ Add Employment Record').click()
        time.sleep(2)
        by_label(page, 'Company Name').fill('Infosys Ltd')
        by_label(page, 'Designation').fill('Systems Engineer')
        by_label(page, 'Employment Type').select_option('Full-Time')
        page.locator('main input[type=date]').nth(0).fill('2020-08-03')   # Date of Joining
        page.locator('main input[type=date]').nth(1).fill('2026-11-28')   # Last Working Date (prev employment)
        by_label(page, 'Total Experience').fill('6 years 4 months')
        by_label(page, 'Reason for Leaving').fill('Better opportunity - career growth')
        by_label(page, 'Currently Employed?').select_option('yes')
        time.sleep(2)
        by_label(page, 'Current Company').fill('Infosys Ltd')
        by_label(page, 'Current Designation').fill('Systems Engineer')
        by_label(page, 'Notice Period').fill('60 days')
        by_label(page, 'Notice Period Buyout').fill('Willing to buyout if needed')
        time.sleep(2)
        page.get_by_role('button', name='Save & Next').click()
        time.sleep(4)

        # ─── 7. Step 6: Document Upload (6 files) ───
        for doc in DOCS:
            page.locator('main input[type=file]').first.set_input_files(doc)
            time.sleep(3.5)
        time.sleep(5)
        print('DEBUG heading:', repr(page.locator('main h2').first.inner_text()))
        print('DEBUG details count:', page.get_by_role('button', name='Details').count())
        btns = page.get_by_role('button', name='Details')
        for i in range(btns.count()):
            el = btns.nth(i)
            vis = el.is_visible()
            box = el.bounding_box()
            print(f'DEBUG btn[{i}] visible={vis} box={box}')
        print('DEBUG file inputs:', page.locator('main input[type=file]').count())
        page.screenshot(path='/tmp/debug-docs-state.png', full_page=True)
        # open Details panel (title-attribute selector is unique to the doc Details buttons)
        for attempt in range(3):
            page.locator('button[title="Document number, issue date and expiry date"]').first.click()
            try:
                page.get_by_placeholder('X1234567').wait_for(state='visible', timeout=6000)
                break
            except Exception:
                continue
        time.sleep(1)
        page.get_by_placeholder('X1234567').fill('1234 5678 9012')
        dates = page.locator('main input[type=date]')
        dates.nth(0).fill('2015-06-15')
        dates.nth(1).fill('2028-06-14')
        page.get_by_role('button', name='Save details').click()
        time.sleep(3)
        page.get_by_role('button', name='Next').first.click()
        time.sleep(4)

        # ─── 8. Step 7: Review & Declaration ───
        time.sleep(2)
        page.get_by_role('checkbox').first.check()
        time.sleep(3)
        page.get_by_role('button', name='Save & Continue to Submit').click()
        page.get_by_text('Submitted to HR', exact=False).first.wait_for(timeout=30000)
        time.sleep(4)

        # ─── 9. My Profile (summary) ───
        page.goto(f'{BASE}/candidate-portal/profile')
        page.wait_for_load_state('networkidle')
        time.sleep(4)

        page.close()
        context.close()
        browser.close()

    files = sorted(f for f in os.listdir(OUT_DIR) if f.endswith('.webm'))
    newest = max(files, key=lambda f: os.path.getmtime(os.path.join(OUT_DIR, f)))
    shutil.copyfile(os.path.join(OUT_DIR, newest), FINAL)
    print(f'VIDEO SAVED: {FINAL} ({os.path.getsize(FINAL)} bytes)')


if __name__ == '__main__':
    main()
