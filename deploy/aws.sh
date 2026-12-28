#!/usr/bin/env bash
# Creates or updates the AWS deployment. Run it in AWS CloudShell, which is already signed in:
#   git clone https://github.com/deepikakanna02/Nostro-Reconciliation.git && ./Nostro-Reconciliation/deploy/aws.sh
# Remove everything, and stop paying for it, with:
#   ./Nostro-Reconciliation/deploy/aws.sh delete
set -euo pipefail
cd "$(dirname "$0")"
stack=${STACK:-nostro}
region=${AWS_REGION:-${AWS_DEFAULT_REGION:-ap-south-1}}
export AWS_DEFAULT_REGION=$region

if [ "${1:-}" = delete ]; then
  aws cloudformation delete-stack --stack-name "$stack"
  aws cloudformation wait stack-delete-complete --stack-name "$stack"
  echo "Deleted $stack in $region"
  exit
fi

echo "Deploying $stack in $region. The first time takes several minutes."
aws cloudformation deploy --stack-name "$stack" --template-file aws.yml --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --parameter-overrides "InstanceType=${INSTANCE_TYPE:-t3.small}"
output() { aws cloudformation describe-stacks --stack-name "$stack" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
url="https://$(output Ip | tr . -).sslip.io"

echo "Waiting for the certificate on $url"
for _ in $(seq 1 60); do curl -fsS -m 5 "$url/health/ready" >/dev/null 2>&1 && ok=1 && break; sleep 5; done
if [ "${ok:-}" = 1 ]; then echo "Live: $url"; else echo "The app is running, but $url does not answer yet. Try it again in a few minutes."; fi
echo "Shell on the server: aws ssm start-session --target $(output InstanceId)"
