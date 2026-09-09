# Local runner image for `npm run ci:local`.
FROM ghcr.io/catthehacker/ubuntu:act-24.04@sha256:f05db75c09fd27e3a7c36a48e3b91c6fe2633d386d37bfb099d1aedd23c9c86d

RUN mkdir -p /opt/hostedtoolcache/node/22.23.2 \
    && chown ubuntu:1000 /opt/hostedtoolcache/node/22.23.2
