#!/bin/bash
set -euo pipefail

PROJECT_ID="${1:?Usage: $0 <project_id> [location] [repository_id] [service_name] [image_tag]}"
LOCATION="${2:-us-central1}"
REPOSITORY_ID="${3:-nodeapp}"
SERVICE_NAME="${4:-nodeapp}"
IMAGE_TAG="${5:-latest}"

IMAGE_URI="${LOCATION}-docker.pkg.dev/${PROJECT_ID}/${REPOSITORY_ID}/${SERVICE_NAME}:${IMAGE_TAG}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

rm -rf code
mkdir -p code
cp -r "${SCRIPT_DIR}/." code/
cd code

docker buildx build --platform linux/amd64 --load --tag "${SERVICE_NAME}:${IMAGE_TAG}" --file ./Dockerfile .
docker tag "${SERVICE_NAME}:${IMAGE_TAG}" "${IMAGE_URI}"
docker push "${IMAGE_URI}"
