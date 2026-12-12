# Craft platform infrastructure.
#
# The root module wires the reusable modules together for one
# environment. Each environment is deployed from its own workspace
# against its own state file.

locals {
  name_prefix = "${var.name_prefix}-${var.environment}"

  common_tags = merge(
    {
      Project     = var.name_prefix
      Environment = var.environment
      ManagedBy   = "terraform"
    },
    var.tags,
  )
}

# --- Network ---------------------------------------------------------------

module "network" {
  source = "./modules/network"

  name_prefix        = local.name_prefix
  vpc_cidr           = var.vpc_cidr
  availability_zones = var.availability_zones
  enable_nat_gateway = var.environment != "local"
  tags               = local.common_tags
}

# --- Data ------------------------------------------------------------------

module "database" {
  source = "./modules/database"

  name_prefix          = local.name_prefix
  vpc_id               = module.network.vpc_id
  subnet_ids           = module.network.private_subnet_ids
  security_group_ids   = [module.network.database_security_group_id]
  instance_class       = var.db_instance_class
  allocated_storage    = var.db_allocated_storage
  multi_az             = var.db_multi_az
  enable_public_access = var.enable_public_access
  tags                 = local.common_tags
}

# --- Object storage --------------------------------------------------------

module "storage" {
  source = "./modules/storage"

  name_prefix   = local.name_prefix
  force_destroy = var.environment == "local" || var.environment == "dev"
  tags          = local.common_tags
}

# --- Kubernetes ------------------------------------------------------------

module "eks" {
  source = "./modules/kubernetes"

  name_prefix = local.name_prefix
  region      = var.region
  subnet_ids  = module.network.private_subnet_ids
  tags        = local.common_tags
}
