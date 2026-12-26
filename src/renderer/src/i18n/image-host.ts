/** Image hosting settings copy, merged into `settings` for every locale. */
export const imageHostEn = {
  sectionImageHostHint: 'Upload images to Tencent COS, Alibaba Cloud OSS or Qiniu Kodo',
  imageHost: 'Image hosting',
  imageHostEnabled: 'Enable image hosting',
  imageHostProvider: 'Provider',
  imageHostBucket: 'Bucket',
  imageHostBucketPlaceholder: 'my-bucket-name',
  imageHostRegion: 'Region',
  imageHostRegionPlaceholder: 'ap-chengdu / cn-hangzhou',
  imageHostRegionPlaceholderQiniu: 'z0',
  imageHostPathPrefix: 'Path prefix',
  imageHostPathPrefixPlaceholder: 'images',
  imageHostPathPrefixHint: 'Optional folder inside the bucket. Uploads are grouped by date.',
  imageHostPublicDomain: 'Custom domain',
  imageHostPublicDomainPlaceholder: 'https://cdn.example.com',
  imageHostPublicDomainHint: 'Optional. Replaces the default public URL computed from the bucket.',
  imageHostCredentials: 'Credentials',
  imageHostCredentialPlaceholder: 'Enter {field}',
  imageHostClearCredential: 'Remove {field}',
  imageHostClearCredentialCancel: 'Keep the saved {field}',
  imageHostReveal: 'Show {field}',
  imageHostHide: 'Hide {field}',
  imageHostSave: 'Save image hosting',
  imageHostSaved: 'Image hosting settings saved',
  imageHostBucketRequired: 'Enter the bucket name before enabling image hosting.',
  imageHostRegionRequired: 'Enter the region before enabling image hosting.',
  imageHostCredentialsRequired: 'Complete the credentials before enabling image hosting.',
  imageHostPublicDomainInvalid: 'Use an https:// address without spaces.',
  imageHostDocs: 'Docs',
  imageHostPrivacy: 'Credentials are saved in the app data folder (image-host.json) and never shown again.',
  imageHostFields: {
    secretId: 'SecretId',
    secretKey: 'SecretKey',
    accessKeyId: 'AccessKey ID',
    accessKeySecret: 'AccessKey Secret',
    accessKey: 'Access Key',
    secretKeyQiniu: 'Secret Key'
  },
  imageHostProviders: {
    'tencent-cos': {
      name: 'Tencent Cloud COS',
      description: 'Object storage from Tencent Cloud, reachable directly from mainland China.',
      note: 'Needs the COS region (for example ap-chengdu) and a SecretId / SecretKey pair.'
    },
    'aliyun-oss': {
      name: 'Alibaba Cloud OSS',
      description: 'Object storage from Alibaba Cloud, reachable directly from mainland China.',
      note: 'Needs the OSS region (for example cn-hangzhou) and an AccessKey ID / SecretKey pair.'
    },
    'qiniu-kodo': {
      name: 'Qiniu Kodo',
      description: 'Object storage from Qiniu Cloud, reachable directly from mainland China.',
      note: 'Needs the storage zone (z0 by default) and an Access Key / Secret Key pair.'
    }
  }
} as const

export const imageHostZh = {
  sectionImageHostHint: '把图片上传到腾讯云 COS、阿里云 OSS 或七牛云 Kodo',
  imageHost: '图床',
  imageHostEnabled: '启用图床',
  imageHostProvider: '服务商',
  imageHostBucket: '存储桶',
  imageHostBucketPlaceholder: 'my-bucket-name',
  imageHostRegion: '地域',
  imageHostRegionPlaceholder: 'ap-chengdu / cn-hangzhou',
  imageHostRegionPlaceholderQiniu: 'z0',
  imageHostPathPrefix: '路径前缀',
  imageHostPathPrefixPlaceholder: 'images',
  imageHostPathPrefixHint: '可选，存储桶内的文件夹。上传的文件会按日期分目录。',
  imageHostPublicDomain: '自定义域名',
  imageHostPublicDomainPlaceholder: 'https://cdn.example.com',
  imageHostPublicDomainHint: '可选。填写后替代按存储桶生成的默认访问地址。',
  imageHostCredentials: '密钥',
  imageHostCredentialPlaceholder: '输入 {field}',
  imageHostClearCredential: '移除 {field}',
  imageHostClearCredentialCancel: '保留已保存的 {field}',
  imageHostReveal: '显示 {field}',
  imageHostHide: '隐藏 {field}',
  imageHostSave: '保存图床设置',
  imageHostSaved: '图床设置已保存',
  imageHostBucketRequired: '启用图床前请先填写存储桶名称。',
  imageHostRegionRequired: '启用图床前请先填写地域。',
  imageHostCredentialsRequired: '启用图床前请先填写完整的密钥。',
  imageHostPublicDomainInvalid: '请填写不含空格的 https:// 地址。',
  imageHostDocs: '文档',
  imageHostPrivacy: '密钥保存在应用数据目录的 image-host.json 中，之后不会再显示。',
  imageHostFields: {
    secretId: 'SecretId',
    secretKey: 'SecretKey',
    accessKeyId: 'AccessKey ID',
    accessKeySecret: 'AccessKey Secret',
    accessKey: 'Access Key',
    secretKeyQiniu: 'Secret Key'
  },
  imageHostProviders: {
    'tencent-cos': {
      name: '腾讯云 COS',
      description: '腾讯云对象存储，国内直连。',
      note: '需要 COS 地域（如 ap-chengdu）以及 SecretId / SecretKey。'
    },
    'aliyun-oss': {
      name: '阿里云 OSS',
      description: '阿里云对象存储，国内直连。',
      note: '需要 OSS 地域（如 cn-hangzhou）以及 AccessKey ID / AccessKey Secret。'
    },
    'qiniu-kodo': {
      name: '七牛云 Kodo',
      description: '七牛云对象存储，国内直连。',
      note: '需要存储区域（默认 z0）以及 Access Key / Secret Key。'
    }
  }
} as const

export const imageHostTw = {
  ...imageHostZh,
  imageHostPrivacy: '金鑰儲存在應用程式資料目錄的 image-host.json 中，之後不會再顯示。',
  sectionImageHostHint: '把圖片上傳到騰訊雲 COS、阿里雲 OSS 或七牛雲 Kodo',
  imageHost: '圖床',
  imageHostEnabled: '啟用圖床',
  imageHostProvider: '服務商',
  imageHostBucket: '儲存桶',
  imageHostRegion: '地域',
  imageHostPathPrefix: '路徑前綴',
  imageHostPathPrefixHint: '可選，儲存桶內的資料夾。上傳的檔案會依日期分目錄。',
  imageHostPublicDomain: '自訂網域',
  imageHostPublicDomainHint: '可選。填寫後取代依儲存桶產生的預設存取位址。',
  imageHostCredentials: '金鑰',
  imageHostCredentialPlaceholder: '輸入 {field}',
  imageHostClearCredential: '移除 {field}',
  imageHostClearCredentialCancel: '保留已儲存的 {field}',
  imageHostReveal: '顯示 {field}',
  imageHostHide: '隱藏 {field}',
  imageHostSave: '儲存圖床設定',
  imageHostSaved: '圖床設定已儲存',
  imageHostBucketRequired: '啟用圖床前請先填寫儲存桶名稱。',
  imageHostRegionRequired: '啟用圖床前請先填寫地域。',
  imageHostCredentialsRequired: '啟用圖床前請先填寫完整的金鑰。',
  imageHostPublicDomainInvalid: '請填寫不含空格的 https:// 位址。',
  imageHostDocs: '文件',
  imageHostProviders: {
    'tencent-cos': {
      name: '騰訊雲 COS',
      description: '騰訊雲物件儲存，國內直連。',
      note: '需要 COS 地域（如 ap-chengdu）以及 SecretId / SecretKey。'
    },
    'aliyun-oss': {
      name: '阿里雲 OSS',
      description: '阿里雲物件儲存，國內直連。',
      note: '需要 OSS 地域（如 cn-hangzhou）以及 AccessKey ID / AccessKey Secret。'
    },
    'qiniu-kodo': {
      name: '七牛雲 Kodo',
      description: '七牛雲物件儲存，國內直連。',
      note: '需要儲存區域（預設 z0）以及 Access Key / Secret Key。'
    }
  }
} as const
