#!/usr/bin/env bash
# Probe contact-form endpoints without submitting a real inquiry.
# A response below HTTP 500 means the endpoint answered (including a 4xx).
# HTTP 5xx, including Cloudflare 521-524, and connection failures fail the check.
# This script never POSTs to FormSubmit or Formspree, so it cannot email those inboxes.
# The Web3Forms POST uses an invalid key plus a filled botcheck field. Web3Forms
# rejects server-side calls before delivery; if a probe were ever mailed, the
# subject starts with [health-check].

set -u

fail=0

probe() {
  local name="$1"
  local url="$2"
  shift 2
  local body_file err_file
  body_file="$(mktemp)"
  err_file="$(mktemp)"
  local code status
  code="$(curl -sS -m 20 -o "$body_file" -w '%{http_code}' "$@" "$url" 2>"$err_file")"
  status=$?
  local snippet
  snippet="$(head -c 180 "$body_file" | tr '\n' ' ')"
  local err
  err="$(head -c 180 "$err_file" | tr '\n' ' ')"
  rm -f "$body_file" "$err_file"

  if [[ ! "$code" =~ ^[0-9]{3}$ || "$code" == "000" ]]; then
    echo "FAIL  $name  $url  no response (curl $status)  $err"
    fail=1
    return
  fi
  if (( code >= 500 )); then
    echo "FAIL  $name  $url  HTTP $code  $snippet"
    fail=1
    return
  fi
  if [[ -n "${REJECT_CODES:-}" ]]; then
    local rejected
    for rejected in $REJECT_CODES; do
      if [[ "$code" == "$rejected" ]]; then
        echo "FAIL  $name  $url  HTTP $code  $snippet"
        fail=1
        return
      fi
    done
  fi
  local note=""
  if [[ "$snippet" == *"Just a moment"* || "$snippet" == *"cf-challenge"* || "$snippet" == *"challenge-platform"* ]]; then
    note=" (bot challenge; origin not confirmed from this client)"
  fi
  echo "OK    $name  $url  HTTP $code$note"
}

echo "Contact form endpoint health (no real submission)"
echo "Checked: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

root="$(cd "$(dirname "$0")/.." && pwd)"
html="$root/contact.html"
web3_key="$(sed -n 's/.*data-web3forms-key="\([^"]*\)".*/\1/p' "$html" | head -1)"
formspree_id="$(sed -n 's/.*data-formspree-id="\([^"]*\)".*/\1/p' "$html" | head -1)"
if [[ "$formspree_id" =~ /f/([A-Za-z0-9]+) ]]; then
  formspree_id="${BASH_REMATCH[1]}"
fi

# Web3Forms has one submit URL for every form. Posting the live access key
# would email the inbox, so this probe uses a fake key, a filled botcheck,
# and a [health-check] subject. A 4xx JSON body means the API answered.
if [[ -z "$web3_key" || ${#web3_key} -lt 8 ]]; then
  echo "FAIL  Web3Forms  data-web3forms-key is missing in contact.html"
  fail=1
else
  echo "OK    Web3Forms key is set in contact.html (live key is not submitted)"
fi
probe "Web3Forms" "https://api.web3forms.com/submit" \
  -X POST \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  --data '{"access_key":"00000000-0000-0000-0000-000000000000","botcheck":"health-check","subject":"[health-check] do not deliver","email":"health-check@example.com","message":"automated uptime probe, discard"}'

# GET on the configured Formspree form. A live form answers 405
# "Please submit POST request." A missing id answers 404. Neither creates a submission.
if [[ -z "$formspree_id" || ! "$formspree_id" =~ ^[A-Za-z0-9]+$ ]]; then
  echo "FAIL  Formspree  data-formspree-id is missing in contact.html"
  fail=1
else
  REJECT_CODES="404" probe "Formspree" "https://formspree.io/f/${formspree_id}" \
    -H 'Accept: application/json' \
    -X GET
  REJECT_CODES=""
fi

probe "FormSubmit" "https://formsubmit.co/ajax/11abbf3c0c0bb9e3ea5676d616ab985a" \
  -H 'Accept: application/json' \
  -X GET

if (( fail != 0 )); then
  echo "One or more form endpoints did not respond successfully."
  exit 1
fi

echo "All probed endpoints responded."
exit 0
