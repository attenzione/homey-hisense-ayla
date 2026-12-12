- test: cover pairing, commands, status polls and re-keying without hardware, through a protocol
  simulator (#1)
  - parity tests check key derivation, encryption, signatures, the register bit layout, the
    property tables and the command payloads byte for byte against captured vectors
  - the first end-to-end test waits for the key exchange, which a slower runner had not finished
