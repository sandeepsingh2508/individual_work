export const digitapAuthToken = () => {
  const clientId = process.env.DIGITAP_CLIENT_ID;
  const clientSecret = process.env.DIGITAP_CLIENT_SECRET;

  return Buffer
    .from(`${clientId}:${clientSecret}`)
    .toString("base64");
};
