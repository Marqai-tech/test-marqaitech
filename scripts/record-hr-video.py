"""Record the HR-side employee creation flow as video.

Drives: HR login (skip welcome modal + tour) -> Preboarding -> Review Documents
-> approve all 6 -> Onboarding Review -> Create Employee (Hired) dialog
(password Generate) -> Create Employee & Send Invite -> invitation email ->
Employees list (new employee record).

Run: python3 scripts/record-hr-video.py
"""
import json
import os
import shutil
import time
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:3000'
OUT_DIR = '/tmp/videos-pw-hr'
FINAL = '/tmp/videos/videoB-hr-employee-creation.webm'
EMAIL_HTML = '/tmp/invitation-email.html'

os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(os.path.dirname(FINAL), exist_ok=True)


def shot(page, path):
    page.screenshot(path=path, full_page=True)
    print('shot:', path)



def goto_retry(page, url, tries=8):
    """Navigate with retries — the local dev server occasionally restarts mid-run."""
    import time as _t
    for i in range(tries):
        try:
            page.goto(url, timeout=45000)
            page.wait_for_load_state('networkidle', timeout=30000)
            return
        except Exception as e:
            print(f'goto retry {i+1} for {url}: {str(e)[:80]}')
            _t.sleep(12)
    raise RuntimeError(f'could not load {url}')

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

        # ─── 1. HR login ───
        page.goto(f'{BASE}/login')
        page.wait_for_load_state('networkidle')
        time.sleep(4)
        page.locator('input[placeholder="Example@email.com"]').first.fill('hr@3boxeshrms.com')
        page.locator('input[placeholder="At least 8 characters"]').first.fill('hr123')
        time.sleep(1)
        btn = page.get_by_role('button', name='Sign In')
        for attempt in range(3):
            if btn.is_enabled():
                break
            page.locator('input[placeholder="Example@email.com"]').first.fill('')
            page.locator('input[placeholder="At least 8 characters"]').first.fill('')
            time.sleep(1)
            page.locator('input[placeholder="Example@email.com"]').first.fill('hr@3boxeshrms.com')
            page.locator('input[placeholder="At least 8 characters"]').first.fill('hr123')
            time.sleep(2)
        btn.click()
        page.wait_for_url('**/home**', timeout=40000)
        time.sleep(4)

        # ─── 2. Skip welcome modal + tour ───
        try:
            page.get_by_role('button', name="Let's Get Started").click(timeout=8000)
            time.sleep(2)
        except Exception:
            pass
        try:
            page.get_by_role('button', name='Skip Tour').click(timeout=8000)
            time.sleep(2)
        except Exception:
            pass
        shot(page, '/tmp/shots/B-01-hrms-home.png')

        # ─── 3. Preboarding dashboard ───
        goto_retry(page, f'{BASE}/preboarding')
        page.wait_for_load_state('networkidle')
        time.sleep(3)
        shot(page, '/tmp/shots/B-02-preboarding-dashboard.png')

        # ─── 4. Review Documents ───
        goto_retry(page, f'{BASE}/preboarding/documents')
        page.wait_for_load_state('networkidle')
        time.sleep(3)
        shot(page, '/tmp/shots/B-03-review-documents-list.png')
        page.get_by_role('button', name='Review', exact=True).first.click()
        time.sleep(3)
        shot(page, '/tmp/shots/B-04-review-panel.png')

        # approve all 6 documents
        for i in range(6):
            approve = page.get_by_role('button', name='Approve', exact=True)
            if approve.count() == 0:
                break
            approve.first.click()
            time.sleep(2)
        time.sleep(2)
        shot(page, '/tmp/shots/B-05-docs-approved.png')

        # ─── 5. Onboarding Review → Create Employee ───
        goto_retry(page, f'{BASE}/onboarding-review')
        page.wait_for_load_state('networkidle')
        time.sleep(3)
        shot(page, '/tmp/shots/B-06-onboarding-review.png')
        page.get_by_text('Rohan Mehta').first.click()
        time.sleep(3)
        shot(page, '/tmp/shots/B-07-candidate-actions.png')
        page.get_by_role('button', name='Create Employee (Hired)').first.click()
        page.get_by_text('Employee ID (auto)').first.wait_for(timeout=20000)
        time.sleep(2)

        # fill the hire form
        page.get_by_placeholder('e.g. firstname@marqaitech.com').fill('rohan.mehta@marqaitech.com')
        page.locator('div:has(>label:has-text("Department")) > select').first.select_option(label='Engineering')
        page.locator('div:has(>label:has-text("Designation")) > select').first.select_option(label='Software Engineer')
        page.locator('div:has(>label:has-text("Work Mode")) > select').first.select_option('hybrid')
        page.get_by_role('button', name='Generate').click()
        time.sleep(1)
        page.locator('button[title="Show"]').first.click()
        time.sleep(1)
        shot(page, '/tmp/shots/B-08-create-employee-dialog.png')
        page.get_by_role('button', name='Create Employee & Send Invite').click()
        time.sleep(8)
        shot(page, '/tmp/shots/B-09-employee-created.png')

        # ─── 6. Show the actual invitation email that was sent ───
        invite = None
        try:
            with open('/tmp/mail-sink.jsonl') as f:
                lines = [json.loads(l) for l in f.read().strip().split('\n') if l.strip()]
            for entry in reversed(lines):
                if 'rohan.mehta@e2etest.dev' in str(entry.get('to', '')) and 'rohan.mehta@marqaitech.com' in str(entry.get('to', '')):
                    invite = entry
                    break
        except FileNotFoundError:
            pass
        if invite:
            with open(EMAIL_HTML, 'w') as f:
                f.write(f"<h3 style='font-family:sans-serif;background:#0b2343;color:#fff;padding:12px 16px;margin:0'>Sent email — To: {invite.get('to')} — Subject: {invite.get('subject')}</h3>{invite.get('html','')}")
            goto_retry(page, f'file://{EMAIL_HTML}')
            time.sleep(3)
            shot(page, '/tmp/shots/B-10-invitation-email.png')

        # ─── 7. Employees list — the new employee record ───
        goto_retry(page, f'{BASE}/employees')
        page.wait_for_load_state('networkidle')
        time.sleep(4)
        try:
            page.get_by_placeholder('Search employees').fill('Rohan')
            time.sleep(3)
        except Exception:
            try:
                page.get_by_placeholder('Search name, email, employee ID').fill('Rohan')
                time.sleep(3)
            except Exception:
                pass
        shot(page, '/tmp/shots/B-11-employee-record.png')

        page.close()
        context.close()
        browser.close()

    files = sorted(f for f in os.listdir(OUT_DIR) if f.endswith('.webm'))
    newest = max(files, key=lambda f: os.path.getmtime(os.path.join(OUT_DIR, f)))
    shutil.copyfile(os.path.join(OUT_DIR, newest), FINAL)
    print(f'VIDEO SAVED: {FINAL} ({os.path.getsize(FINAL)} bytes)')


if __name__ == '__main__':
    main()
