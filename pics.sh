for f in $(ls results/*/pictures/*failed* 2>/dev/null | head -5); do echo "PIC $f"; base64 < "$f" | tr -d '\n'; echo; done
