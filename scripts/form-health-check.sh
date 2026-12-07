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
  local note=""
  if [[ "$snippet" == *"Just a moment"* || "$snippet" == *"cf-challenge"* || "$snippet" == *"challenge-platform"* ]]; then
    note=" (bot challenge; origin not confirmed from this client)"
  fi
  echo "OK    $name  $url  HTTP $code$note"
}

echo "Contact form endpoint health (no real submission)"
echo "Checked: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

probe "Web3Forms" "https://api.web3forms.com/submit" \
  -X POST \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  --data '{"access_key":"00000000-0000-0000-0000-000000000000","botcheck":"health-check","subject":"[health-check] do not deliver","email":"health-check@example.com","message":"automated uptime probe, discard"}'

probe "Formspree" "https://formspree.io/f/healthcheckinvalid" \
  -H 'Accept: application/json' \
  -X GET

probe "FormSubmit" "https://formsubmit.co/ajax/11abbf3c0c0bb9e3ea5676d616ab985a" \
  -H 'Accept: application/json' \
  -X GET

if (( fail != 0 )); then
  echo "One or more form endpoints did not respond successfully."
  exit 1
fi

echo "All probed endpoints responded."
exit 0
