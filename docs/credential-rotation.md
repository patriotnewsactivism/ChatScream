# Credential rotation

Keep credential material in the provider's secret store or the protected runtime configuration described in [DEPLOY.md](../DEPLOY.md). Record only credential identifiers, deployment revisions, and verification results in the incident record. Redeploy every service and worker that uses the credential, exercise the affected integration, and revoke the old credential. Revoke confirmed exposed material immediately where the provider supports it and restore service with a replacement. Review provider activity logs for unexpected use.

| Credential | Rotation and verification |
| --- | --- |
| EC2 SSH key pairs | Create a replacement access path and verify it from a separate session. Remove the old public key from `authorized_keys` on all instances launched with it. Update launch templates and autoscaling configuration, retire the EC2 key pair, and verify new and existing instances. Check SSH and AWS audit logs. |
| GCP deployment identity, AWS IAM keys, and S3-compatible storage keys | Replace the provider principal or key using the same minimum required roles. Update the GitHub Actions identity or API and worker secret bindings. Verify deployment or object upload and download, as applicable, and disable or delete the superseded key. |
| `POSTGRES_URL` and `REDIS_URL` | Provision a replacement database role or Redis credential, update all API and worker bindings, and check readiness, persistence, and session operations. Revoke the previous role or credential after every consumer switches. |
| Google, YouTube, Facebook, Twitch, and TikTok OAuth client secrets | Rotate each affected secret in its provider console, update the API binding, and verify callback and refresh flows. Check existing connections and reconnect or revoke affected provider grants if needed. Rotate user-owned RTMP keys at each destination, then re-enter them in Studio and check a private test broadcast. |
| `AUTH_STATE_SECRET` and `GUEST_INVITE_SECRET` | Generate distinct high-entropy replacements and deploy the new value to every replica together. Start fresh OAuth and guest-invite flows, and verify the new callbacks and invites. In-flight OAuth requests and old invites may need to be restarted or reissued. |
| `CREDENTIAL_ENCRYPTION_KEY` | Inventory encrypted records and test a backed-up migration that decrypts with the old key and re-encrypts with the new one. Validate rollback and reads before changing the binding. If the old key was exposed, rotate the affected underlying credentials too. |
| Stripe secret key and webhook signing secret | Rotate in Stripe and update the API. Verify checkout and delivery of a signed test webhook in the matching mode. Retire the former API key and signing secret. |
| Anthropic or Bedrock, Gemini, OpenRouter, and Anam credentials | Revoke the affected credential in the issuing provider, replace the server-side binding, and verify a minimal provider request. Review usage and billing for the affected credential. |
| Sentry DSNs and GitHub or deployment-platform tokens | Rotate the DSN or token at the provider, update its configured consumers, and verify error ingestion or deployment. For browser DSNs, rebuild and redeploy the frontend with the new DSN. |

## Historical findings

Gitleaks 8.30.1 identified three distinct findings across fetched branch history. Rotation or revocation needs confirmation from the deployment and provider owners.

| Finding | First identified commit | Where to verify |
| --- | --- | --- |
| EC2 SSH private key | `10cd910` | EC2 launch templates, key inventory, and each instance's SSH configuration |
| `AUTH_STATE_SECRET` in a historical `.env` | `b741218` | Hermes runtime configuration and any previous Cloud Run secret bindings |
| Bedrock-pattern credential under `ANTHROPIC_API_KEY` in a historical template | `e1e6551` | AWS Bedrock and Anthropic credential owners, to establish the issuer and revocation status |

After those checks, coordinate any history rewrite with the repository owner, review and update all affected refs and downstream clones, and rerun the full-history scan. Treat revocation and history cleanup as separate steps.

## Scan commands

```sh
gitleaks dir --redact=100 .
gitleaks git --log-opts='--all --full-history -m' --redact=100 .
```

The Secret Scan workflow checks the checked-out tree and the commit range introduced by each pull request or push to `main`. Require its `secret-scan` status in the main-branch ruleset to prevent merging when the scan fails.
