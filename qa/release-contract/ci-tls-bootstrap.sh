#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# GitHub's fresh service container only, using a unique short-lived local CA.
# Never use provider credentials, never modify any external database.
: "${MSF_RELEASE_PG_CONTAINER:?missing isolated postgres service container}"
: "${RUNNER_TEMP:?missing CI scratch directory}"
: "${GITHUB_ENV:?missing GitHub environment file}"
[[ "$MSF_RELEASE_PG_CONTAINER" =~ ^[0-9a-f]{12,64}$ ]] || { echo "Unexpected service container id"; exit 1; }
[[ "${MSF_RELEASE_DATABASE_URL:-}" == "postgresql://msf_test:msf_fixture_only@127.0.0.1:55439/msf_release_test" ]] || { echo "Refusing non-fixture DSN"; exit 1; }
[[ "${NODE_TLS_REJECT_UNAUTHORIZED:-}" != "0" ]] || { echo "TLS verification explicitly disabled"; exit 1; }
certdir="$(mktemp -d "$RUNNER_TEMP/msf-ci-tls.XXXXXX")"
container="$MSF_RELEASE_PG_CONTAINER"
image_id="$(docker inspect --format '{{.Image}}' "$container")"
[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Missing immutable fixture image identity"; exit 1; }

# Driver uses 127.0.0.1:55439; Node may verify a pre-connected IP socket as localhost. Assert both local identities.
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 \
  -subj '/CN=MSF disposable CI fixture CA' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$certdir/ca.key" -out "$certdir/ca.crt"
openssl req -new -newkey rsa:2048 -nodes -sha256 \
  -subj '/CN=127.0.0.1' -keyout "$certdir/server.key" -out "$certdir/server.csr"
cat > "$certdir/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1,DNS:localhost
EOF
openssl x509 -req -in "$certdir/server.csr" -CA "$certdir/ca.crt" \
  -CAkey "$certdir/ca.key" -CAcreateserial -sha256 -days 2 \
  -extfile "$certdir/server.ext" -out "$certdir/server.crt"
openssl verify -CAfile "$certdir/ca.crt" -verify_ip 127.0.0.1 -purpose sslserver "$certdir/server.crt"
openssl verify -CAfile "$certdir/ca.crt" -verify_hostname localhost -purpose sslserver "$certdir/server.crt"

# Copy only the leaf key/certificate to the job's disposable service container.
# The CA private key stays in the runner temp directory and is never uploaded.
identity="$(docker exec --user postgres "$container" psql -v ON_ERROR_STOP=1 -U msf_test -d msf_release_test -Atc "select current_database() || ':' || current_user")"
[[ "$identity" == "msf_release_test:msf_test" ]] || { echo "Refusing unexpected fixture database"; exit 1; }
docker cp "$certdir/server.crt" "$container:/tmp/msf-ci-server.crt"
docker cp "$certdir/server.key" "$container:/tmp/msf-ci-server.key"
docker exec --user root "$container" chown postgres:postgres /tmp/msf-ci-server.crt /tmp/msf-ci-server.key
docker exec --user root "$container" chmod 600 /tmp/msf-ci-server.key
docker exec --user postgres "$container" psql -v ON_ERROR_STOP=1 -U msf_test -d msf_release_test \
  -c "ALTER SYSTEM SET ssl_cert_file='/tmp/msf-ci-server.crt'" \
  -c "ALTER SYSTEM SET ssl_key_file='/tmp/msf-ci-server.key'" \
  -c "ALTER SYSTEM SET ssl='on'" \
  -c "SELECT pg_reload_conf()"
for i in {1..30}; do
  if [[ "$(docker exec --user postgres "$container" psql -v ON_ERROR_STOP=1 -U msf_test -d msf_release_test -Atc 'SHOW ssl')" == on ]]; then
    echo "MSF_RELEASE_TLS_CA=$certdir/ca.crt" >> "$GITHUB_ENV"
    echo "MSF_RELEASE_PG_IMAGE_ID=$image_id" >> "$GITHUB_ENV"
    exit 0
  fi
  sleep 1
done
echo "Fixture did not enable TLS after configuration reload"
exit 1
