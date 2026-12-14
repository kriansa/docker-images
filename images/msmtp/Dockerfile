FROM docker.io/library/alpine:3.25.0

ARG MSMTP_VERSION=1.8.34-r0
RUN addgroup -Sg 900 msmtp && adduser -SDHu 900 -G msmtp msmtp && \
  apk add --no-cache libcap dumb-init "msmtp=$MSMTP_VERSION" && \
  setcap cap_net_bind_service=+ep /usr/bin/msmtpd && apk del libcap

USER msmtp
VOLUME /etc/msmtprc
ENTRYPOINT ["dumb-init"]

CMD ["msmtpd", "--interface=0.0.0.0", "--port=25"]
